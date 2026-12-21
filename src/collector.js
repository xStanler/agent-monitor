'use strict';
// Reads Claude Code's local state (~/.claude/sessions and ~/.claude/projects transcripts)
// and turns it into a snapshot of live agents, their subagents, context and token usage.
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { closingQuestion } = require('./closing-question');
const os = require('os');

const CLAUDE_DIR = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
const SESSIONS_DIR = path.join(CLAUDE_DIR, 'sessions');
const PROJECTS_DIR = path.join(CLAUDE_DIR, 'projects');

const DAY_MS = 86400000;
const HISTORY_DAYS = 7;
const SUBAGENT_STALE_MS = 10 * 60 * 1000;   // unfinished subagent with no writes for this long = not running
const RECENT_SUBAGENT_MS = 30 * 60 * 1000;  // finished subagents stay listed this long
const MAX_INITIAL_READ = 64 * 1024 * 1024;  // only read the tail of huge transcripts
const DISCOVER_EVERY_MS = 5000;
const MAX_EVENTS = 80;
const TASK_DONE_RE = /<tool-use-id>(toolu_[A-Za-z0-9]+)<\/tool-use-id>.{0,600}?<status>(?:completed|failed|killed|stopped)<\/status>/g;

const zero = () => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
function addUsage(acc, u, sign = 1) {
  acc.input += sign * u.input;
  acc.output += sign * u.output;
  acc.cacheRead += sign * u.cacheRead;
  acc.cacheWrite += sign * u.cacheWrite;
}
const total = (u) => u.input + u.output + u.cacheRead + u.cacheWrite;
function normUsage(u) {
  return {
    input: u.input_tokens || 0,
    output: u.output_tokens || 0,
    cacheRead: u.cache_read_input_tokens || 0,
    cacheWrite: u.cache_creation_input_tokens || 0,
  };
}
function dayKey(ts) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function clip(s, n = 90) {
  s = String(s ?? '').replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

// A short human-readable summary of what a tool call is doing.
function summarizeTool(name, input) {
  if (!input || typeof input !== 'object') return '';
  switch (name) {
    case 'Bash': case 'PowerShell': return clip(input.description || input.command);
    case 'Read': case 'Edit': case 'Write': case 'NotebookEdit':
      return input.file_path ? path.basename(String(input.file_path)) : '';
    case 'Grep': case 'Glob': return clip(input.pattern);
    case 'WebFetch': return clip(input.url);
    case 'WebSearch': return clip(input.query);
    case 'Agent': case 'Task': return clip(input.description || input.prompt);
    case 'AskUserQuestion': return clip(input.questions?.[0]?.question);
    case 'Skill': return clip(input.skill);
    default: {
      const v = Object.values(input).find((x) => typeof x === 'string');
      return v ? clip(v) : '';
    }
  }
}

class Transcript {
  constructor(file, onUsage) {
    this.file = file;
    this.onUsage = onUsage;     // (ts, deltaTokens), feeds the burn meter
    this.reset();
  }
  reset() {
    this.offset = 0;
    this.rest = Buffer.alloc(0);
    this.msgs = new Map();     // message id -> { day, u } (streamed messages repeat ids)
    this.pending = new Map();  // tool_use id -> { name, detail, ts }
    this.tokens = zero();
    this.lastUsage = null;
    this.model = null;
    this.lastTs = 0;
    this.mtime = 0;
    this.ended = false;       // last assistant message ended its turn (subagent finished)
    this.doneToolUses = new Map(); // Agent tool_use id -> when its background task completed
    this.memory = { files: new Map(), commands: new Map(), started: new Set() };   // Markdown it opened, see vault.js
    this.wokenTs = 0;         // a subagent that had finished was given more work at this time
    this.rounds = 1;          // how many times it was given work
    this.events = [];         // recent activity for the detail view (bounded)
    this.lastText = '';       // end of Claude's latest message, to spot a closing question
    this.firstPrompt = '';    // the task a subagent was given
  }

  pushEvent(e) {
    this.events.push(e);
    if (this.events.length > MAX_EVENTS) this.events.splice(0, this.events.length - MAX_EVENTS);
  }

  async update(stat, daily) {
    this.mtime = stat.mtimeMs;
    if (stat.size < this.offset) {               // rewritten: undo our contribution and start over
      for (const { day, u } of this.msgs.values()) addUsage(daily(day), u, -1);
      this.reset();
      this.mtime = stat.mtimeMs;
    }
    if (stat.size === this.offset) return;

    let start = this.offset;
    let skipFirstLine = false;
    if (start === 0 && stat.size > MAX_INITIAL_READ) {
      start = stat.size - MAX_INITIAL_READ;
      skipFirstLine = true;
    }
    const len = stat.size - start;
    const buf = Buffer.alloc(len);
    const fh = await fsp.open(this.file, 'r');
    try { await fh.read(buf, 0, len, start); } finally { await fh.close(); }
    this.offset = stat.size;

    let data = this.rest.length ? Buffer.concat([this.rest, buf]) : buf;
    const lastNl = data.lastIndexOf(0x0a);
    if (lastNl === -1) { this.rest = data; return; }
    this.rest = Buffer.from(data.subarray(lastNl + 1));
    const lines = data.subarray(0, lastNl).toString('utf8').split('\n');
    if (skipFirstLine) lines.shift();
    for (const line of lines) {
      if (line.includes('<tool-use-id>')) {
        // Background subagent completion notices arrive in the parent transcript.
        // A notice is repeated when it is delivered, maybe after the agent was woken again: only the first copy has the right time.
        const first = line.includes('"operation":"enqueue"');
        const at = Date.parse(/"timestamp":"([^"]+)"/.exec(line)?.[1]) || 0;
        for (const m of line.matchAll(TASK_DONE_RE)) if (first || !this.doneToolUses.has(m[1])) this.doneToolUses.set(m[1], at);
      }
      if (line.includes('"hook_success"') && line.includes('# Agent memory vault: ')) {
        try { const a = JSON.parse(line).attachment; if (a?.type === 'hook_success') this.memory.started.add(String(a.content || a.stdout || '').slice(0, 40000)); } catch { /* cut off */ }
        continue;
      }
      if (!line.includes('"assistant"') && !line.includes('"user"')) continue;
      let d;
      try { d = JSON.parse(line); } catch { continue; }
      this.handle(d, daily);
    }
  }

  handle(d, daily) {
    const ts = Date.parse(d.timestamp) || 0;
    if (ts > this.lastTs) this.lastTs = ts;
    const m = d.message;
    if (!m || typeof m !== 'object') return;

    if (d.type === 'assistant') {
      const synthetic = m.model === '<synthetic>';
      if (m.model && !synthetic) this.model = m.model;
      if (m.usage && m.id && !synthetic) {
        const u = normUsage(m.usage);
        const prev = this.msgs.get(m.id);
        const day = prev ? prev.day : dayKey(ts || Date.now());
        if (prev) { addUsage(this.tokens, prev.u, -1); addUsage(daily(day), prev.u, -1); }
        addUsage(this.tokens, u);
        addUsage(daily(day), u);
        this.onUsage?.(ts, total(u) - (prev ? total(prev.u) : 0));
        this.msgs.set(m.id, { day, u });
        this.lastUsage = u;
      }
      if (Array.isArray(m.content)) {
        for (const b of m.content) {
          if (b && b.type === 'tool_use') {
            const detail = summarizeTool(b.name, b.input);
            this.noteMemory(b.input);
            this.pending.set(b.id, { name: b.name, detail, ts });
            this.pushEvent({ kind: 'tool', id: b.id, name: b.name, detail, ts, endTs: 0, error: false });
          } else if (b && b.type === 'text' && b.text && b.text.trim()) {
            this.pushEvent({ kind: 'text', text: clip(b.text, 400), ts });
            this.lastText = b.text.trim().slice(-1500);
          }
        }
      }
      if (m.stop_reason) this.ended = m.stop_reason === 'end_turn' || m.stop_reason === 'stop_sequence';
    } else if (d.type === 'user') {
      if (d.origin?.kind && this.ended) {          // its parent sent it on, or one of its own subagents reported back
        this.wokenTs = ts;
        if (d.origin.kind !== 'task-notification') this.rounds++;
      }
      this.ended = false;
      const c = m.content;
      const notePrompt = (text) => {
        text = String(text || '').trim();
        if (!text || text.startsWith('<')) return;            // command wrappers, reminders
        this.lastText = '';
        if (!this.firstPrompt) this.firstPrompt = clip(text, 1200);
        this.pushEvent({ kind: 'prompt', text: clip(text, 400), ts });
      };
      if (typeof c === 'string') {
        if (!d.isMeta) { this.pending.clear(); notePrompt(c); }  // a fresh prompt: anything older was abandoned
      } else if (Array.isArray(c)) {
        let hasResult = false, text = '';
        for (const b of c) {
          if (b?.type === 'tool_result') {
            hasResult = true;
            this.pending.delete(b.tool_use_id);
            for (let i = this.events.length - 1; i >= 0; i--) {
              const e = this.events[i];
              if (e.kind === 'tool' && e.id === b.tool_use_id) { e.endTs = ts; e.error = !!b.is_error; break; }
            }
          } else if (b?.type === 'text') text += (text ? '\n' : '') + (b.text || '');
        }
        if (text && !hasResult && !d.isMeta) { this.pending.clear(); notePrompt(text); }
      }
    }
  }

  // Which Markdown files a tool call opened. Whether they are in the vault is decided later, in vault.js.
  noteMemory(input) {
    if (!input || typeof input !== 'object') return;
    const { files, commands } = this.memory;
    const file = input.file_path;
    if (typeof file === 'string' && /\.md$/i.test(file) && files.size < 2000) {
      const text = [input.content, input.new_string, ...(Array.isArray(input.edits) ? input.edits.map((e) => e?.new_string) : [])].filter((x) => typeof x === 'string').join('\n');
      const changed = typeof input.content === 'string' || typeof input.new_string === 'string' || Array.isArray(input.edits);
      const heads = [...text.matchAll(/^## (.+)$/gm)].map((m) => m[1].trim()).slice(0, 60);
      files.set(file + (changed ? '\n' + (heads.join('\n') || text.slice(0, 160)) : ''), { path: file, changed, heads, snippet: text.trim().slice(0, 160) });
    }
    if (typeof input.command === 'string' && /\.md\b/i.test(input.command) && commands.size < 1000) {
      const paths = (input.command.slice(0, 20000).match(/"[^"\n]+"|'[^'\n]+'|[^\s"'`;|&<>()]+/g) || []).map((p) => p.replace(/^["']|["']$/g, '')).filter((p) => /[\\/]|\.md$/i.test(p) && p.length < 300);
      commands.set(paths.join('\n'), paths);
    }
  }

  contextTokens() {
    const u = this.lastUsage;
    return u ? u.input + u.cacheRead + u.cacheWrite : 0;
  }
}

function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

async function readJson(file) {
  try { return JSON.parse(await fsp.readFile(file, 'utf8')); } catch { return null; }
}

async function readdirSafe(dir) {
  try { return await fsp.readdir(dir, { withFileTypes: true }); } catch { return []; }
}

class Collector {
  constructor({ onUsage } = {}) {
    this.onUsage = onUsage;
    this.transcripts = new Map();  // file -> Transcript
    this.mainFiles = new Map();    // sessionId -> main transcript path
    this.subFiles = new Map();     // sessionId -> [{ file, agentId }]
    this.watched = [];             // files to stat each tick
    this.dailyMap = new Map();
    this.metaCache = new Map();    // meta file -> { mtime, data }
    this.lastDiscover = 0;
    this.daily = (key) => {
      let v = this.dailyMap.get(key);
      if (!v) { v = zero(); this.dailyMap.set(key, v); }
      return v;
    };
  }

  async discover() {
    this.lastDiscover = Date.now();
    const cutoff = Date.now() - HISTORY_DAYS * DAY_MS;
    const found = [];
    for (const proj of await readdirSafe(PROJECTS_DIR)) {
      if (!proj.isDirectory()) continue;
      const pdir = path.join(PROJECTS_DIR, proj.name);
      for (const ent of await readdirSafe(pdir)) {
        if (ent.isFile() && ent.name.endsWith('.jsonl')) {
          found.push({ file: path.join(pdir, ent.name), sessionId: ent.name.slice(0, -6) });
        } else if (ent.isDirectory() && /^[0-9a-f-]{36}$/.test(ent.name)) {
          const sdir = path.join(pdir, ent.name, 'subagents');
          for (const f of await readdirSafe(sdir)) {
            if (f.isFile() && f.name.startsWith('agent-') && f.name.endsWith('.jsonl')) {
              found.push({ file: path.join(sdir, f.name), sessionId: ent.name, agentId: f.name.slice(6, -6) });
            }
          }
        }
      }
    }
    const mainFiles = new Map(), subFiles = new Map(), watched = [];
    for (const f of found) {
      if (!this.transcripts.has(f.file)) {
        let st;
        try { st = await fsp.stat(f.file); } catch { continue; }
        if (st.mtimeMs < cutoff) continue;
        this.transcripts.set(f.file, new Transcript(f.file, this.onUsage));
      }
      watched.push(f.file);
      if (f.agentId) {
        if (!subFiles.has(f.sessionId)) subFiles.set(f.sessionId, []);
        subFiles.get(f.sessionId).push({ file: f.file, agentId: f.agentId });
      } else {
        mainFiles.set(f.sessionId, f.file);
      }
    }
    this.mainFiles = mainFiles;
    this.subFiles = subFiles;
    this.watched = watched;
  }

  async refreshTranscripts() {
    await Promise.all(this.watched.map(async (file) => {
      const t = this.transcripts.get(file);
      let st;
      try { st = await fsp.stat(file); } catch { return; }
      if (st.mtimeMs === t.mtime && st.size === t.offset) return;
      try { await t.update(st, this.daily); } catch { /* transient read error; retry next tick */ }
    }));
  }

  async readMeta(transcriptFile) {
    const metaFile = transcriptFile.replace(/\.jsonl$/, '.meta.json');
    let st;
    try { st = await fsp.stat(metaFile); } catch { return {}; }
    const cached = this.metaCache.get(metaFile);
    if (cached && cached.mtime === st.mtimeMs) return cached.data;
    const data = { ...(await readJson(metaFile)), mtime: st.mtimeMs };
    this.metaCache.set(metaFile, { mtime: st.mtimeMs, data });
    return data;
  }

  async liveSessions() {
    const out = [];
    for (const ent of await readdirSafe(SESSIONS_DIR)) {
      if (!ent.isFile() || !/^\d+\.json$/.test(ent.name)) continue;
      const s = await readJson(path.join(SESSIONS_DIR, ent.name));
      if (s && s.sessionId && s.pid && pidAlive(s.pid)) out.push(s);
    }
    return out;
  }

  // extra: sessions without a session file, such as background ones (remote.js).
  async tick(settings, extra = []) {
    if (Date.now() - this.lastDiscover > DISCOVER_EVERY_MS) await this.discover();
    await this.refreshTranscripts();
    const live = await this.liveSessions();
    const known = new Set(live.map((s) => s.sessionId));
    return this.build(settings, [...live, ...extra.filter((s) => !known.has(s.sessionId))]);
  }

  // Everything the detail pane shows for one agent (session) or one of its subagents.
  detail(sessionId, agentId, settings) {
    const session = this.lastSessions?.get(sessionId) || null;
    let file = this.mainFiles.get(sessionId);
    let sub = null;
    if (agentId) {
      file = (this.subFiles.get(sessionId) || []).find((x) => x.agentId === agentId)?.file;
      sub = session?.subagents.find((a) => a.id === agentId) || null;
    }
    // A new session has no transcript until its first message: show it empty.
    const t = (file && this.transcripts.get(file)) || (session && !agentId ? new Transcript('') : null);
    if (!t) return null;
    const now = Date.now();
    const events = t.events.slice(-60).reverse().map((e) => ({
      ...e,
      durationMs: e.kind === 'tool' ? ((e.endTs || now) - e.ts) : 0,
      running: e.kind === 'tool' && !e.endTs && t.pending.has(e.id),
    }));
    const lastText = [...t.events].reverse().find((e) => e.kind === 'text')?.text || '';
    return {
      sessionId,
      agentId: agentId || null,
      kind: agentId ? 'subagent' : 'session',
      session,
      subagent: sub,
      task: agentId ? t.firstPrompt : '',
      lastText,
      model: t.model,
      context: this.contextOf(t, settings),
      tokens: { ...t.tokens, total: total(t.tokens) },
      lastTs: t.lastTs,
      events,
      now,
    };
  }

  /** What a session and its subagents opened, for Vault.usedBy(). Null when its transcript isn't known. */
  touched(sessionId) {
    const files = [this.mainFiles.get(sessionId), ...(this.subFiles.get(sessionId) || []).map((x) => x.file)];
    const all = files.map((f) => this.transcripts.get(f)?.memory).filter(Boolean);
    if (!all.length) return null;
    return { files: all.flatMap((m) => [...m.files.values()]), commands: all.flatMap((m) => [...m.commands.values()]), started: all.flatMap((m) => [...m.started]) };
  }

  contextOf(t, settings) {
    const tokens = t ? t.contextTokens() : 0;
    let limit = settings.contextLimit || 200000;
    if (tokens > limit) limit = 1000000;
    return { tokens, limit, pct: Math.min(100, Math.round((tokens / limit) * 100)) };
  }

  async build(settings, live) {
    const now = Date.now();
    const sessions = [];
    for (const s of live) {
      const t = this.transcripts.get(this.mainFiles.get(s.sessionId));
      const tokens = t ? { ...t.tokens } : zero();
      const subagents = [];
      const files = this.subFiles.get(s.sessionId) || [];
      for (const { file, agentId } of files) {
        const st = this.transcripts.get(file);
        if (!st) continue;
        addUsage(tokens, st.tokens);
        const meta = await this.readMeta(file);
        // Its completion notice goes to whoever started it: the session, or another subagent.
        const starter = meta.parentAgentId ? this.transcripts.get(files.find((x) => x.agentId === meta.parentAgentId)?.file) : t;
        const notifiedTs = (meta.toolUseId && starter?.doneToolUses.get(meta.toolUseId)) ?? -1;
        // Finished counts only until it is woken again, as happens in a loop.
        const finished = (meta.finished && meta.mtime >= st.wokenTs) || (notifiedTs >= 0 && notifiedTs >= st.wokenTs);
        const running = !finished && !st.ended && now - st.mtime < SUBAGENT_STALE_MS;
        const lastTs = Math.max(st.lastTs, st.mtime);
        const pend = [...st.pending.values()].sort((a, b) => b.ts - a.ts)[0];
        subagents.push({
          id: agentId,
          parentId: meta.parentAgentId || null,
          finished,
          rounds: st.rounds,
          waitsFor: 0,
          type: meta.agentType || 'subagent',
          description: meta.description || '',
          model: st.model || meta.model || null,
          background: meta.requestShape === 'background',
          running,
          activity: pend ? { name: pend.name, detail: pend.detail } : null,
          pendingTs: pend ? pend.ts : 0,
          context: this.contextOf(st, settings),
          tokens: { ...st.tokens, total: total(st.tokens) },
          lastTs,
        });
      }
      waitForChildren(subagents);
      for (const a of subagents) if (!a.running) { a.activity = null; a.pendingTs = 0; }
      for (let i = subagents.length; i--;) if (!subagents[i].running && now - subagents[i].lastTs > RECENT_SUBAGENT_MS) subagents.splice(i, 1);
      subagents.sort((a, b) => (b.running - a.running) || (b.lastTs - a.lastTs));
      const runningSubs = subagents.filter((x) => x.running);

      let state = stateOf(s.status, t, runningSubs);
      if (s.stale) state = { kind: 'idle', label: 'Waiting for you', detail: s.needs || '', from: null };
      else if (state.kind === 'input' && s.needs) state = { ...state, detail: s.needs };
      sessions.push({
        id: s.sessionId,
        pid: s.pid || 0,
        ...(s.jobId ? { jobId: s.jobId, place: 'Background' } : {}),
        bridge: s.bridgeSessionId || null,
        name: s.name || path.basename(s.cwd || '') || s.sessionId.slice(0, 8),
        cwd: s.cwd || '',
        kind: s.kind || 'interactive',
        status: s.status || 'unknown',
        since: s.statusUpdatedAt || s.updatedAt || s.startedAt || 0,
        startedAt: s.startedAt || 0,
        state,
        ask: s.status === 'idle' && t?.ended ? closingQuestion(t.lastText) : '',
        model: t?.model || null,
        context: this.contextOf(t, settings),
        tokens: { ...tokens, total: total(tokens) },
        lastTs: Math.max(t?.lastTs || 0, s.updatedAt || 0),
        subagents: subagents.map(({ pendingTs, finished, ...rest }) => rest),
      });
    }

    const rank = { question: 0, permission: 0, input: 1, working: 2, idle: 3 };
    sessions.sort((a, b) => (rank[a.state.kind] - rank[b.state.kind]) || (b.lastTs - a.lastTs));
    this.lastSessions = new Map(sessions.map((s) => [s.id, s]));

    const days = [];
    for (let i = HISTORY_DAYS - 1; i >= 0; i--) {
      const key = dayKey(now - i * DAY_MS);
      const u = this.dailyMap.get(key) || zero();
      days.push({ key, ...u, total: total(u) });
    }
    const today = days[days.length - 1];

    return {
      now,
      claudeDir: CLAUDE_DIR,
      sessions,
      counts: {
        sessions: sessions.length,
        working: sessions.filter((s) => s.state.kind === 'working').length,
        needsYou: sessions.filter((s) => s.needsYou = ['question', 'permission', 'input'].includes(s.state.kind)).length,
        subagents: sessions.reduce((n, s) => n + s.subagents.filter((x) => x.running).length, 0),
      },
      today,
      days,
    };
  }
}


// A subagent with running subagents of its own writes nothing until they report back, and its turn may
// have ended. It is still at work unless it has really finished.
function waitForChildren(subs) {
  const byId = new Map(subs.map((a) => [a.id, a]));
  for (let changed = true; changed;) {          // each pass can only turn more of them to running, so this ends
    changed = false;
    for (const a of subs) {
      const p = a.running && byId.get(a.parentId);
      if (p && !p.running && !p.finished) { p.running = true; changed = true; }
    }
  }
  for (const a of subs) {
    if (!a.running || (a.activity && a.activity.name !== 'Agent' && a.activity.name !== 'Task')) continue;
    a.waitsFor = subs.filter((x) => x.running && x.parentId === a.id).length;
    if (a.waitsFor) { a.activity = null; a.pendingTs = 0; }
  }
}

// What a session is doing right now, in words. Permission prompts raised by a subagent
// put the parent session into "waiting", so pending tool calls of running subagents count too.
function stateOf(status, t, runningSubs) {
  const candidates = [];
  if (t) for (const p of t.pending.values()) {
    if (p.name !== 'Agent' && p.name !== 'Task') candidates.push({ ...p, from: null });
  }
  for (const sub of runningSubs) {
    if (sub.activity) candidates.push({ ...sub.activity, ts: sub.pendingTs, from: sub.type });
  }
  candidates.sort((a, b) => b.ts - a.ts);
  const top = candidates[0];
  const describe = (p) => p.name + (p.detail ? ': ' + p.detail : '');

  if (status === 'waiting') {
    if (top?.name === 'AskUserQuestion') return { kind: 'question', label: 'Has a question', detail: top.detail, from: top.from };
    if (top?.name === 'ExitPlanMode') return { kind: 'permission', label: 'Plan ready for review', detail: '', from: top.from };
    if (top) return { kind: 'permission', label: 'Needs permission', detail: describe(top), from: top.from };
    return { kind: 'input', label: 'Waiting for you', detail: '', from: null };
  }
  if (status === 'busy') {
    if (top && !top.from) return { kind: 'working', label: 'Working', detail: describe(top), from: null };
    if (runningSubs.length) {
      const n = runningSubs.length;
      return { kind: 'working', label: 'Working', detail: `${n} subagent${n > 1 ? 's' : ''} running`, from: null };
    }
    return { kind: 'working', label: 'Working', detail: 'Thinking…', from: null };
  }
  if (status === 'idle') return { kind: 'idle', label: 'Idle', detail: '', from: null };
  return { kind: 'idle', label: status || 'Unknown', detail: '', from: null };
}

module.exports = { Collector, CLAUDE_DIR };
