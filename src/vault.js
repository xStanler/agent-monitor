'use strict';
// Reads a memory vault: an Obsidian folder of plain Markdown that agents write to, with Projects/<name>/Overview.md
// (its `repo:` says which folders belong to the project), Decisions.md, Log.md and free notes that link to each other.
// Only reads. The graph has one node per project, per dated entry of a Decisions or Log file, and per other note.
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');

const MAX_NOTES = 3000, MAX_BYTES = 512 * 1024, MAX_ENTRIES = 24;   // newest entries of each list in a project's graph
const FEW = 30;                // a vault this small shows its entries on the page of all projects too
const SKIP_DIRS = new Set(['templates', '_scripts', 'node_modules']);
const SKIP_FILES = new Set(['agents.md', 'claude.md', 'gemini.md', 'readme.md']);   // rules for agents, not memories
const WIN = process.platform === 'win32';

const slashes = (p) => String(p || '').replace(/\\/g, '/');
// One spelling for each path. Git Bash writes E:\Vault as /e/Vault.
function norm(p) {
  p = slashes(p);
  if (WIN) p = p.replace(/^\/([a-z])\//i, '$1:/');
  p = path.posix.normalize(p).replace(/\/+$/, '');
  return WIN || process.platform === 'darwin' ? p.toLowerCase() : p;
}
const under = (p, root) => p === root || p.startsWith(root + '/');
const readText = (f) => { try { return fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, ''); } catch { return ''; } };
const isDir = (d) => { try { return fs.statSync(d).isDirectory(); } catch { return false; } };

function obsidianConfig() {
  const home = os.homedir();
  return process.platform === 'win32' ? path.join(process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'obsidian', 'obsidian.json')
    : process.platform === 'darwin' ? path.join(home, 'Library', 'Application Support', 'obsidian', 'obsidian.json')
    : path.join(process.env.XDG_CONFIG_HOME || path.join(home, '.config'), 'obsidian', 'obsidian.json');
}

/** The vault folder: the one chosen in Settings, else the one agents are set up with, else one Obsidian knows with a Projects folder. */
function findVault({ chosen, claudeDir, env = process.env, config = obsidianConfig() } = {}) {
  if (chosen) return isDir(chosen) ? chosen : null;
  const guesses = [env.AGENT_VAULT];
  const hook = /([^"'\s\\]?[^"'\n]*?)[\\/]+_scripts[\\/]+vault-context\.mjs/.exec(readText(path.join(claudeDir || '', 'settings.json')));
  if (hook) guesses.push(hook[1].replace(/\\\\/g, '\\').replace(/^\s*node(\.exe)?\s+/, '').replace(/^\\?["']/, '').replace(/^\\+(?=[A-Za-z]:)/, ''));
  try { for (const v of Object.values(JSON.parse(readText(config)).vaults || {}).sort((a, b) => (b.ts || 0) - (a.ts || 0))) if (isDir(path.join(v.path, 'Projects'))) guesses.push(v.path); } catch { /* no Obsidian */ }
  return guesses.find((g) => g && isDir(g)) || null;
}

// ---- one note ----
function frontmatter(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
  const data = {};
  if (m) for (const l of m[1].split(/\r?\n/)) {
    const kv = /^([\w-]+):\s*(.*)$/.exec(l);
    if (kv) data[kv[1].toLowerCase()] = kv[2].trim().replace(/^(["'])(.*)\1$/, '$2');
  }
  return { data, body: m ? text.slice(m[0].length) : text };
}
function linksIn(text) {
  const plain = text.replace(/```[\s\S]*?(```|$)/g, '').replace(/`[^`\n]*`/g, '');
  return [...plain.matchAll(/\[\[([^\]|#\n]+)(?:#[^\]|\n]*)?(?:\\?\|[^\]\n]*)?\]\]/g)].map((m) => slashes(m[1].trim()).replace(/\\$/, '').replace(/\.md$/i, ''));
}
function parse(rel, text) {
  const { data, body } = frontmatter(text);
  const parts = rel.replace(/\.md$/i, '').split('/'), base = parts[parts.length - 1];
  const inProject = parts[0].toLowerCase() === 'projects' && parts.length > 2 ? parts[1] : '';
  const project = inProject || (data.project && data.project !== 'global' ? data.project : '');
  const role = inProject && parts.length === 3 ? { overview: 'project', decisions: 'decision', log: 'log' }[base.toLowerCase()] : null;
  const heading = /^#\s+(.+)$/m.exec(body);
  let entries = [];
  if (role === 'decision' || role === 'log') {
    entries = body.split(/^(?=## )/m).filter((e) => e.startsWith('## ')).map((e) => {
      const head = e.slice(3, (e.indexOf('\n') + 1 || e.length + 1) - 1).trim();
      const d = /^(\d{4}-\d{2}-\d{2})\s*(?:[—–:-]\s*)?(.*)$/.exec(head);
      return { head, date: d ? d[1] : '', title: (d && d[2]) || head, text: e.slice(e.indexOf('\n') + 1 || e.length).trim(), links: linksIn(e) };
    });
  }
  const kind = role || (base.toLowerCase() === 'home' && parts.length === 1 ? 'home' : { lesson: 'lesson', session: 'session', decision: 'decision', project: 'note' }[data.type] || (parts[0].toLowerCase() === 'knowledge' ? 'lesson' : 'note'));
  return { rel, kind, role, project, title: role === 'project' ? parts[1] : (heading ? heading[1].trim() : base), date: data.updated || data.created || '', status: data.status || '',
    repos: role === 'project' && data.repo ? data.repo.split(/[;,]/).map((r) => r.trim()).filter(Boolean) : [], body: body.trim(), links: linksIn(body), entries };
}

class Vault {
  constructor() { this.root = null; this.cache = new Map(); this.notes = []; }

  async load(root) {
    if (root !== this.root) { this.cache.clear(); this.root = root; }
    this.notes = [];
    if (!root) return this;
    const found = [];
    const walk = async (dir, rel) => {
      let list = [];
      try { list = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
      for (const e of list) {
        if (e.name.startsWith('.') || found.length >= MAX_NOTES) continue;
        const r = rel ? rel + '/' + e.name : e.name;
        if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name.toLowerCase())) await walk(path.join(dir, e.name), r); }
        else if (e.isFile() && /\.md$/i.test(e.name) && !(!rel && SKIP_FILES.has(e.name.toLowerCase()))) found.push(r);
      }
    };
    await walk(root, '');
    for (const rel of found) {
      const file = path.join(root, rel);
      try {
        const st = await fsp.stat(file);
        let c = this.cache.get(rel);
        if (!c || c.mtime !== st.mtimeMs || c.size !== st.size) {
          if (st.size > MAX_BYTES) continue;
          c = { mtime: st.mtimeMs, size: st.size, note: parse(rel, (await fsp.readFile(file, 'utf8')).replace(/^\uFEFF/, '')) };
          this.cache.set(rel, c);
        }
        this.notes.push(c.note);
      } catch { /* removed or locked meanwhile */ }
    }
    const have = new Set(found);
    for (const rel of this.cache.keys()) if (!have.has(rel)) this.cache.delete(rel);
    return this;
  }

  projects() { return this.notes.filter((n) => n.kind === 'project').map((n) => ({ name: n.project, status: n.status })).sort((a, b) => a.name.localeCompare(b.name)); }

  /** The project whose `repo:` holds this folder; the longest match wins. */
  projectFor(cwd) {
    if (!cwd) return null;
    const real = (p) => { try { return norm(fs.realpathSync.native(p)); } catch { return norm(p); } };
    const at = [norm(cwd), real(cwd)];
    let best = null, len = 0;
    for (const n of this.notes) for (const r of n.repos) for (const root of new Set([norm(r), real(r)])) {
      if (root.length > len && at.some((c) => under(c, root))) { best = n.project; len = root.length; }
    }
    return best;
  }

  _index() {
    const byPath = new Map(), byName = new Map(), overview = new Map();
    for (const n of this.notes) {
      const p = n.rel.replace(/\.md$/i, '').toLowerCase();
      byPath.set(p, n);
      const base = p.split('/').pop();
      if (!byName.has(base)) byName.set(base, n);
      if (n.kind === 'project') overview.set(n.project.toLowerCase(), n);
    }
    return { overview, find: (l) => byPath.get(l.toLowerCase()) || byName.get(l.toLowerCase().split('/').pop()) || null };
  }

  /**
   * { nodes: [{ id, kind, title, date, project, used }], links: [[id, id]], older }.
   * project: only that one, with its entries, what they link to and what the session used. Without it, every note as one node,
   * and the entries too while they fit (`few`).
   */
  graph({ project = null, used = new Map(), few = FEW } = {}) {
    const open = !!project || this.notes.reduce((n, x) => n + (x.entries.length || 1), 0) <= few;
    const { overview, find } = this._index();
    const nodes = new Map(), links = new Map();
    let older = 0;
    const add = (id, n) => { if (!nodes.has(id)) nodes.set(id, { id, used: used.get(id) || null, ...n }); };
    const link = (a, b) => { if (a && b && a !== b && nodes.has(a) && nodes.has(b)) links.set(a < b ? a + '\n' + b : b + '\n' + a, [a, b]); };
    const same = (n) => !project || n.project.toLowerCase() === project.toLowerCase();
    // A list of entries is shown as its entries, or stands behind its project.
    const idOf = (n) => (n.role === 'decision' || n.role === 'log' ? overview.get(n.project.toLowerCase())?.rel || n.rel : n.rel);
    const addNote = (n) => add(idOf(n) === n.rel ? n.rel : idOf(n), (idOf(n) === n.rel ? n : overview.get(n.project.toLowerCase())) && pick(idOf(n) === n.rel ? n : overview.get(n.project.toLowerCase())));
    const pick = (n) => ({ kind: n.kind, title: n.title, date: n.date, project: n.project, status: n.status });
    const from = [];     // [id, links] of what is shown

    for (const n of this.notes) {
      if (!same(n)) continue;
      if (n.kind === 'home') continue;     // an index: it links to everything and says nothing
      addNote(n);
      if (open && n.entries.length) {
        const shown = n.entries.map((e, i) => ({ ...e, id: n.rel + '#' + i })).sort((a, b) => (used.has(b.id) - used.has(a.id)) || b.date.localeCompare(a.date)).slice(0, MAX_ENTRIES);
        older += n.entries.length - shown.length;
        for (const e of shown) { add(e.id, { kind: n.role, title: e.title, date: e.date, project: n.project, status: '' }); from.push([e.id, e.links]); link(idOf(n), e.id); }
      } else from.push([idOf(n), n.links]);
    }
    if (project) {
      for (const [, ls] of from.slice()) for (const l of ls) { const n = find(l); if (n && n.kind !== 'home') addNote(n); }
      for (const id of used.keys()) { const n = this.notes.find((x) => x.rel === id.split('#')[0]); if (n && !same(n) && n.kind !== 'home') addNote(n); }
      const own = overview.get(project.toLowerCase())?.rel;
      // Notes elsewhere that point at this project belong in its picture too.
      for (const n of this.notes) if (!same(n) && n.kind !== 'home' && n.kind !== 'project' && !n.role && n.links.some((l) => { const t = find(l); return t && idOf(t) === own; })) { addNote(n); from.push([n.rel, n.links]); }
    }
    for (const [id, ls] of from) for (const l of ls) { const n = find(l); if (n) link(id, idOf(n)); }
    for (const n of this.notes) if (nodes.has(n.rel) && n.project && n.kind !== 'project') link(overview.get(n.project.toLowerCase())?.rel, n.rel);
    return { nodes: [...nodes.values()], links: [...links.values()], older };
  }

  /**
   * What a session read or changed, as id -> 'read' | 'changed'. `t` is Collector.touched():
   * files opened with the file tools, paths named in shell commands, and memory printed when the session started.
   */
  usedBy(t) {
    const used = new Map(), root = this.root && norm(this.root);
    if (!root || !t) return used;
    const mark = (id, how) => { if (used.get(id) !== 'changed') used.set(id, how); };
    const byPath = new Map(this.notes.map((n) => [norm(root + '/' + n.rel), n]));
    const whole = (n, how) => { mark(n.rel, how); n.entries.forEach((e, i) => mark(n.rel + '#' + i, how)); };
    const alias = (n) => { const o = n.role && n.role !== 'project' && this.notes.find((x) => x.kind === 'project' && x.project === n.project); return o || null; };
    for (const f of t.files) {
      const n = byPath.get(norm(f.path));
      if (!n) continue;
      if (!f.changed) { whole(n, 'read'); continue; }
      const hit = n.entries.map((e, i) => i).filter((i) => f.heads.includes(n.entries[i].head) || (f.snippet && !f.heads.length && n.entries[i].text.includes(f.snippet)));
      if (n.entries.length) { for (const i of hit) mark(n.rel + '#' + i, 'changed'); if (!hit.length && alias(n)) mark(alias(n).rel, 'changed'); }
      else mark(n.rel, 'changed');
    }
    for (const c of t.commands) {
      if (!c.some((p) => under(norm(p), root))) continue;
      for (const p of c) { const n = byPath.get(norm(p)) || byPath.get(norm(root + '/' + p)); if (n) whole(n, 'read'); }
    }
    for (const text of t.started) {
      if (!under(norm(/# Agent memory vault: (.+)/.exec(text)?.[1]?.trim()), root)) continue;
      const name = /^## Current project: (.+)$/m.exec(text)?.[1]?.trim();
      for (const n of this.notes) {
        if (n.kind === 'home') mark(n.rel, 'read');
        if (!name || n.project !== name) continue;
        if (n.kind === 'project') mark(n.rel, 'read');
        if (n.role === 'log') n.entries.forEach((e, i) => { if (text.includes('## ' + e.head)) mark(n.rel + '#' + i, 'read'); });
      }
    }
    return used;
  }

  text(id) {
    const [rel, i] = String(id).split('#');
    const n = this.notes.find((x) => x.rel === rel);
    if (!n) return null;
    const e = i === undefined ? null : n.entries[+i];
    return { id, file: rel, title: e ? e.title : n.title, date: e ? e.date : n.date, kind: n.kind, project: n.project, text: (e ? e.text : n.body.replace(/^#\s+.+\r?\n?/, '').trim()).slice(0, 20000) };
  }
}

module.exports = { Vault, findVault, norm };
