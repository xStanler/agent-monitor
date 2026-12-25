'use strict';
// Long-range history across ALL Claude Code transcripts (~/.claude/projects), parsed incrementally
// and cached to disk so restarts are fast. Keeps only aggregates, never message bodies.
//
//   const { History } = require('./history');
//   const history = new History();             // options: { claudeDir, cachePath }
//   await history.refresh();                   // async, yields between files; call every ~60 s
//   history.get();                             // { allTime, days, dayTotals, projects, sessions, tools, waits, updatedAt }
//
// Claude Code deletes old transcripts (30 days by default). Their totals stay in the cache, marked
// `gone`, so all-time figures never shrink. Deleting the cache file loses the totals of deleted transcripts.
//
// "waits" measures time agents sat waiting on you: AskUserQuestion / ExitPlanMode calls, plus
// tool calls that you approved or rejected by hand (permissionDecision.source starts with "user"),
// measured from the tool_use to its tool_result.
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');

const CACHE_VERSION = 1;
const CHUNK = 4 * 1024 * 1024;
const MAX_PARSE_LINE = 8 * 1024 * 1024;
const RECENT_IDS = 64;          // streamed assistant messages repeat ids on adjacent lines
const MAX_PENDING = 200;
const DAYS = 30;
const DAY_MS = 86400000;
const WAIT_TOOLS = new Set(['AskUserQuestion', 'ExitPlanMode']);

const tick = () => new Promise((r) => setImmediate(r));
const dayKey = (ts) => {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const clip = (s, n = 80) => {
  s = String(s ?? '').replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
};
const usageOf = (u) => {
  const output = u.output_tokens || 0;
  const cacheRead = u.cache_read_input_tokens || 0;
  return { total: (u.input_tokens || 0) + output + cacheRead + (u.cache_creation_input_tokens || 0), output, cacheRead };
};

function emptyAgg() {
  return {
    cwd: null, start: 0, end: 0, model: null,
    total: 0, output: 0, cacheRead: 0, prompts: 0,
    models: {},          // model id -> [total, output]
    days: {},            // dayKey -> [total, output]
    tools: {},           // name -> [calls, errors]
    toolCalls: 0, toolErrors: 0,
    waitTotal: 0, waitLongest: 0, waitCount: 0,
    aiTitle: null, customTitle: null, firstPrompt: null,
  };
}

function emptyFileState() {
  return { size: 0, mtime: 0, offset: 0, agg: emptyAgg(), recent: [], pending: {}, ids: [] };
}

class History {
  constructor(opts = {}) {
    this.claudeDir = opts.claudeDir || process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
    this.projectsDir = path.join(this.claudeDir, 'projects');
    this.cachePath = opts.cachePath || path.join(this.claudeDir, 'agent-dock', 'history-cache.json');
    this.files = {};        // path -> { sessionId, agentId|null, ...fileState }
    this.owner = new Map(); // message key -> file state that counts it (branched sessions copy old messages)
    this.loaded = false;
    this.refreshing = null;
    this.result = null;
    this.updatedAt = 0;
  }

  async loadCache() {
    this.loaded = true;
    try {
      const c = JSON.parse(await fsp.readFile(this.cachePath, 'utf8'));
      if (c.version === CACHE_VERSION && c.files) {
        this.files = c.files;
        for (const s of Object.values(this.files)) for (const k of s.ids) this.owner.set(k, s);
      }
    } catch (e) {
      // An unreadable cache may hold totals of deleted transcripts: set it aside instead of overwriting it.
      if (e.code !== 'ENOENT') { try { await fsp.rename(this.cachePath, this.cachePath + '.bad'); } catch { /* best effort */ } }
    }
  }

  async saveCache() {
    try {
      await fsp.mkdir(path.dirname(this.cachePath), { recursive: true });
      const tmp = this.cachePath + '.tmp';
      await fsp.writeFile(tmp, JSON.stringify({ version: CACHE_VERSION, files: this.files }));
      await fsp.rename(tmp, this.cachePath);
    } catch { /* cache is best effort */ }
  }

  refresh() {
    if (!this.refreshing) this.refreshing = this._refresh().finally(() => { this.refreshing = null; });
    return this.refreshing;
  }

  async _refresh() {
    if (!this.loaded) await this.loadCache();
    const found = await this.discover();
    const seen = new Set(found.map((f) => f.file));
    let changed = false;
    // Transcripts that were deleted keep their totals; ones that only moved are counted at the new path.
    const idOf = (x) => `${x.sessionId}/${x.agentId || ''}`;
    const present = new Set(found.map(idOf));
    for (const [file, s] of Object.entries(this.files)) {
      if (seen.has(file)) continue;
      if (present.has(idOf(s))) { this.disown(s); delete this.files[file]; changed = true; }
      else if (!s.gone) { s.gone = true; s.pending = {}; s.agg.firstPrompt = null; changed = true; }
    }
    for (const f of found) {
      let st;
      try { st = await fsp.stat(f.file); } catch { continue; }
      let s = this.files[f.file];
      if (!s || st.size < s.offset) { if (s) this.disown(s); s = { sessionId: f.sessionId, agentId: f.agentId, ...emptyFileState() }; this.files[f.file] = s; }
      if (s.gone) { delete s.gone; changed = true; }
      if (st.size === s.offset && st.mtimeMs === s.mtime) continue;
      try { await this.parseFrom(f.file, s, st.size); } catch { continue; }
      s.size = st.size; s.mtime = st.mtimeMs;
      changed = true;
      await tick();
    }
    this.result = this.aggregate();
    this.updatedAt = Date.now();
    if (changed) await this.saveCache();
    return this.result;
  }

  disown(s) { for (const k of s.ids) if (this.owner.get(k) === s) this.owner.delete(k); }

  // True when this file is the one that counts the message; false for a copy of one already counted.
  claim(key, s) {
    const o = this.owner.get(key);
    if (o) return o === s;
    this.owner.set(key, s);
    s.ids.push(key);
    return true;
  }

  async discover() {
    const out = [];
    const rd = async (d) => { try { return await fsp.readdir(d, { withFileTypes: true }); } catch { return []; } };
    for (const proj of await rd(this.projectsDir)) {
      if (!proj.isDirectory()) continue;
      const pdir = path.join(this.projectsDir, proj.name);
      for (const ent of await rd(pdir)) {
        if (ent.isFile() && ent.name.endsWith('.jsonl')) {
          out.push({ file: path.join(pdir, ent.name), sessionId: ent.name.slice(0, -6), agentId: null });
        } else if (ent.isDirectory() && /^[0-9a-f-]{36}$/.test(ent.name)) {
          for (const f of await rd(path.join(pdir, ent.name, 'subagents'))) {
            if (f.isFile() && f.name.startsWith('agent-') && f.name.endsWith('.jsonl')) {
              out.push({ file: path.join(pdir, ent.name, 'subagents', f.name), sessionId: ent.name, agentId: f.name.slice(6, -6) });
            }
          }
        }
      }
    }
    return out;
  }

  async parseFrom(file, s, size) {
    const fh = await fsp.open(file, 'r');
    try {
      let pos = s.offset;
      let rest = Buffer.alloc(0);
      while (pos < size) {
        const len = Math.min(CHUNK, size - pos);
        const buf = Buffer.alloc(len);
        const { bytesRead } = await fh.read(buf, 0, len, pos);
        if (!bytesRead) break;
        pos += bytesRead;
        let data = rest.length ? Buffer.concat([rest, buf.subarray(0, bytesRead)]) : buf.subarray(0, bytesRead);
        let start = 0, nl;
        while ((nl = data.indexOf(0x0a, start)) !== -1) {
          if (nl - start <= MAX_PARSE_LINE) this.line(data.toString('utf8', start, nl), s);
          start = nl + 1;
        }
        rest = Buffer.from(data.subarray(start));
        if (rest.length > MAX_PARSE_LINE * 2) rest = Buffer.alloc(0); // runaway line: drop it
        await tick();
      }
      s.offset = pos - rest.length; // unfinished last line is re-read next time
    } finally { await fh.close(); }
  }

  line(text, s) {
    // Cheap prefilter before JSON.parse.
    const isA = text.includes('"assistant"'), isU = text.includes('"user"');
    const isT = text.includes('"ai-title"') || text.includes('"custom-title"');
    if (!isA && !isU && !isT) return;
    let d;
    try { d = JSON.parse(text); } catch { return; }
    const a = s.agg;
    if (d.type === 'ai-title' && d.aiTitle) { a.aiTitle = clip(d.aiTitle); return; }
    if (d.type === 'custom-title' && d.customTitle) { a.customTitle = clip(d.customTitle); return; }
    if (d.type !== 'assistant' && d.type !== 'user') return;
    const ts = Date.parse(d.timestamp) || 0;
    if (ts) { if (!a.start || ts < a.start) a.start = ts; if (ts > a.end) a.end = ts; }
    if (!a.cwd && d.cwd) a.cwd = d.cwd;
    const m = d.message;
    if (!m || typeof m !== 'object') return;

    if (d.type === 'assistant') {
      if (m.id && !this.claim(m.id.slice(-12), s)) return;
      if (m.model && m.model !== '<synthetic>') a.model = m.model;
      if (m.usage && m.id && m.model !== '<synthetic>') {
        const u = usageOf(m.usage);
        const prev = s.recent.find((r) => r[0] === m.id);
        const day = prev ? prev[1] : dayKey(ts || Date.now());
        const dd = a.days[day] || (a.days[day] = [0, 0]);
        const mm = a.models[m.model || 'unknown'] || (a.models[m.model || 'unknown'] = [0, 0]);
        const add = (t, o, c) => { a.total += t; a.output += o; a.cacheRead += c; dd[0] += t; dd[1] += o; mm[0] += t; mm[1] += o; };
        if (prev) { add(-prev[2], -prev[3], -prev[4]); prev[2] = u.total; prev[3] = u.output; prev[4] = u.cacheRead; }
        else { s.recent.push([m.id, day, u.total, u.output, u.cacheRead]); if (s.recent.length > RECENT_IDS) s.recent.shift(); }
        add(u.total, u.output, u.cacheRead);
      }
      if (Array.isArray(m.content)) for (const b of m.content) {
        if (b?.type !== 'tool_use') continue;
        a.toolCalls++;
        (a.tools[b.name] || (a.tools[b.name] = [0, 0]))[0]++;
        s.pending[b.id] = [b.name, ts];
        const keys = Object.keys(s.pending);
        if (keys.length > MAX_PENDING) delete s.pending[keys[0]];
      }
      return;
    }

    // user
    const c = m.content;
    if (!s.agentId && !d.isMeta) {
      const txt = typeof c === 'string' ? c : Array.isArray(c) ? (c.find((b) => b?.type === 'text')?.text || '') : '';
      if (txt && !txt.trimStart().startsWith('<') && !(Array.isArray(c) && c.some((b) => b?.type === 'tool_result'))) {
        if (!d.uuid || this.claim(d.uuid.slice(0, 13), s)) a.prompts++;
        if (!a.firstPrompt) a.firstPrompt = clip(txt);
      }
    }
    if (!Array.isArray(c)) return;
    for (const b of c) {
      if (b?.type !== 'tool_result') continue;
      const p = s.pending[b.tool_use_id];
      delete s.pending[b.tool_use_id];
      if (b.is_error) {
        a.toolErrors++;
        if (p) (a.tools[p[0]] || (a.tools[p[0]] = [0, 0]))[1]++;
      }
      if (p && ts && p[1]) {
        const byHand = String(d.permissionDecision?.source || '').startsWith('user');
        if (WAIT_TOOLS.has(p[0]) || byHand) {
          const w = Math.max(0, ts - p[1]);
          a.waitTotal += w; a.waitCount++;
          if (w > a.waitLongest) a.waitLongest = w;
        }
      }
    }
  }

  aggregate() {
    const now = Date.now();
    const dayMap = new Map();
    for (let i = DAYS - 1; i >= 0; i--) dayMap.set(dayKey(now - i * DAY_MS), { total: 0, output: 0 });
    const sessions = new Map(), tools = new Map(), projects = new Map();
    let waitTotal = 0, waitLongest = 0, waitCount = 0;
    const allDays = new Map(), models = new Map();
    const sum = { total: 0, output: 0, cacheRead: 0, prompts: 0, toolCalls: 0, toolErrors: 0 };

    for (const s of Object.values(this.files)) {
      const a = s.agg;
      for (const k of Object.keys(sum)) sum[k] += a[k];
      for (const [id, [t, o]] of Object.entries(a.models)) {
        const m = models.get(id) || { model: id, total: 0, output: 0 };
        m.total += t; m.output += o; models.set(id, m);
      }
      for (const [k, [t, o]] of Object.entries(a.days)) { allDays.set(k, (allDays.get(k) || 0) + t); const d = dayMap.get(k); if (d) { d.total += t; d.output += o; } }
      for (const [name, [calls, errors]] of Object.entries(a.tools)) {
        const t = tools.get(name) || { name, calls: 0, errors: 0 };
        t.calls += calls; t.errors += errors; tools.set(name, t);
      }
      waitTotal += a.waitTotal; waitCount += a.waitCount; waitLongest = Math.max(waitLongest, a.waitLongest);

      let x = sessions.get(s.sessionId);
      if (!x) {
        x = { sessionId: s.sessionId, title: null, project: null, start: 0, end: 0, tokens: { total: 0, output: 0 },
          model: null, toolCalls: 0, toolErrors: 0, subagents: 0, _ai: null, _custom: null, _first: null };
        sessions.set(s.sessionId, x);
      }
      if (s.agentId) x.subagents++;
      else {
        x._ai = a.aiTitle; x._custom = a.customTitle; x._first = a.firstPrompt;
        if (a.cwd) x.project = a.cwd;
        if (a.model) x.model = a.model;
      }
      if (!x.project && a.cwd) x.project = a.cwd;
      if (!x.model && a.model) x.model = a.model;
      if (a.start && (!x.start || a.start < x.start)) x.start = a.start;
      if (a.end > x.end) x.end = a.end;
      x.tokens.total += a.total; x.tokens.output += a.output;
      x.toolCalls += a.toolCalls; x.toolErrors += a.toolErrors;
    }

    const all = [...sessions.values()].filter((x) => x.end).map((x) => {
      const { _ai, _custom, _first, ...rest } = x;
      return { ...rest, title: _custom || _ai || _first || x.sessionId.slice(0, 8), durationMs: x.end - x.start };
    });
    for (const x of all) {
      const key = x.project || '(unknown)';
      const p = projects.get(key) || { project: key, sessions: 0, tokens: { total: 0, output: 0 }, lastActive: 0 };
      p.sessions++; p.tokens.total += x.tokens.total; p.tokens.output += x.tokens.output;
      if (x.end > p.lastActive) p.lastActive = x.end;
      projects.set(key, p);
    }

    const busiest = [...allDays].sort((x, y) => y[1] - x[1])[0];
    const allTime = {
      ...sum,
      input: sum.total - sum.output - sum.cacheRead,   // fresh input, including what was written to cache
      sessions: all.length,
      subagents: all.reduce((n, x) => n + x.subagents, 0),
      activeDays: [...allDays.values()].filter((t) => t > 0).length,
      since: all.reduce((m, x) => (x.start && (!m || x.start < m) ? x.start : m), 0),
      busiestDay: busiest ? { key: busiest[0], total: busiest[1] } : null,
      models: [...models.values()].filter((m) => m.total > 0).sort((x, y) => y.total - x.total),
    };

    return {
      updatedAt: now,
      allTime,
      days: [...dayMap].map(([key, v]) => ({ key, ...v })),
      dayTotals: Object.fromEntries([...allDays].filter(([, t]) => t > 0)),   // every day ever, for combining computers
      projects: [...projects.values()].sort((a, b) => b.lastActive - a.lastActive),
      sessions: all.sort((a, b) => b.end - a.end).slice(0, 50),
      tools: [...tools.values()].sort((a, b) => b.calls - a.calls).slice(0, 15),
      waits: { totalWaitMs: waitTotal, longestWaitMs: waitLongest, count: waitCount },
    };
  }

  get() { return this.result; }
}

module.exports = { History };
