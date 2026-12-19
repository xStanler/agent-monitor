'use strict';
// Command line agents other than Claude Code: which ones there are, which are running in a terminal,
// and how each is started. Found by looking at the list of running programs, so all that is known
// is that an agent runs, since when and (macOS, Linux) in which folder, not what it is doing.
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const { run } = require('./platform/common');
const { loginShell } = require('./platform/terminals');

const POLL_MS = 4000;
// bin: the command. pkg: its npm package, for agents that run inside node.
// prompt: arguments before a first message, as documented; missing when there is no documented way.
// headless: arguments that mean "no terminal session".
const AGENTS = [
  { id: 'claude', name: 'Claude Code', bin: 'claude', prompt: [] },
  { id: 'codex', name: 'Codex', bin: 'codex', pkg: '@openai/codex', prompt: [], headless: ['exec', 'e', 'review', 'app-server', 'mcp-server', 'cloud', 'sandbox'] },
  { id: 'gemini', name: 'Gemini CLI', bin: 'gemini', pkg: '@google/gemini-cli', prompt: ['-i'], headless: ['-p', '--prompt', '--acp', '--experimental-acp'] },
  { id: 'antigravity', name: 'Antigravity', bin: 'agy' },
  { id: 'copilot', name: 'Copilot CLI', bin: 'copilot', pkg: '@github/copilot', prompt: ['-i'], headless: ['-p', '--prompt', '--acp'] },
  { id: 'opencode', name: 'OpenCode', bin: 'opencode', pkg: 'opencode-ai', prompt: ['--prompt'], headless: ['run', 'serve', 'web', 'acp'] },
  { id: 'cursor', name: 'Cursor CLI', bin: 'cursor-agent', headless: ['-p', '--print'] },
  { id: 'aider', name: 'Aider', bin: 'aider', headless: ['-m', '--message', '--message-file', '-f'] },
  { id: 'amp', name: 'Amp', bin: 'amp', pkg: '@sourcegraph/amp', headless: ['-x', '--execute'] },
  { id: 'goose', name: 'goose', bin: 'goose', start: ['session'], headless: ['run', 'web', 'acp', 'serve', 'schedule'] },
  { id: 'qwen', name: 'Qwen Code', bin: 'qwen', pkg: '@qwen-code/qwen-code', prompt: ['-i'], headless: ['-p', '--prompt', '--acp', '--experimental-acp'] },
  { id: 'crush', name: 'Crush', bin: 'crush', pkg: '@charmland/crush', headless: ['run', 'server'] },
  { id: 'droid', name: 'Droid', bin: 'droid', pkg: 'droid', headless: ['exec', 'daemon'] },
  { id: 'kiro', name: 'Kiro CLI', bin: 'kiro-cli', headless: ['--no-interactive', 'acp'] },
  { id: 'cline', name: 'Cline', bin: 'cline', pkg: 'cline', headless: ['--acp'] },
  { id: 'kimi', name: 'Kimi Code', bin: 'kimi', pkg: '@moonshot-ai/kimi-code', headless: ['-p', '--print', 'acp', 'web'] },
  { id: 'auggie', name: 'Auggie', bin: 'auggie', pkg: '@augmentcode/auggie', headless: ['-p', '--print', '--acp'] },
];
const NEVER = ['--version', '-v', '-V', '--help', '-h', 'mcp', 'login', 'logout', 'auth', 'update', 'upgrade', 'completion', 'plugin', 'config'];
const INTERPRETERS = /^(node|bun|deno|python[\d.]*|py|pypy[\d.]*)$/;
// Windows has no tty column: an agent counts when it was started from one of these.
const SHELLS = /^(cmd|powershell|pwsh|bash|sh|zsh|fish|nu|elvish|xonsh|windowsterminal|openconsole|conhost|wezterm-gui|alacritty|ghostty|kitty|tabby|hyper|mintty|conemu\w*)$/;

/** The built-in agents plus commands the user typed in Settings ("foo, bar"). */
function allAgents(extra = '') {
  const own = String(extra).split(',').map((s) => s.trim()).filter((s) => /^[\w][\w.-]{0,60}$/.test(s) && !AGENTS.some((a) => a.bin === s));
  return [...AGENTS, ...[...new Set(own)].map((bin) => ({ id: 'own-' + bin, name: bin, bin }))];
}

function splitArgs(line) {
  const out = [];
  for (const m of String(line || '').matchAll(/"((?:\\"|[^"])*)"|'([^']*)'|(\S+)/g)) out.push(m[1] ?? m[2] ?? m[3]);
  return out;
}
const slash = (s) => String(s).replace(/\\/g, '/');
const baseName = (p) => slash(p).split('/').pop().toLowerCase().replace(/\.(exe|cmd|bat|ps1|[cm]?js|py)$/, '');

/** The agent a process is a terminal session of, or null. `name` is the program's own name, `line` its command line. */
function matchAgent(name, line, agents = AGENTS) {
  const args = splitArgs(line);
  let rest = args.slice(1);
  let agent = agents.find((a) => a.bin === baseName(name));
  if (!agent && INTERPRETERS.test(baseName(name))) {
    const i = rest.findIndex((a, n) => !a.startsWith('-') && !/^(-r|--require|--import|--loader|-X|-W)$/.test(rest[n - 1] || ''));
    if (i < 0) return null;
    const script = slash(rest[i]);
    rest = rest.slice(i + 1);
    agent = agents.find((a) => (a.pkg && script.includes(`/node_modules/${a.pkg}/`)) || baseName(script) === a.bin || script.includes(`/${a.bin}/versions/`));
  }
  if (!agent) return null;
  const first = rest.find((a) => !a.startsWith('-'));
  const no = [...NEVER, ...(agent.headless || [])];
  if (no.includes(first) && first === rest[0]) return null;
  return rest.some((a) => a.startsWith('-') && no.includes(a.split('=')[0])) ? null : agent;
}

/**
 * Terminal sessions in a process list. A launcher and the program it starts count once (the launcher).
 * @param {{ pid: number, ppid: number, name: string, line?: string, tty?: string, started?: number }[]} procs
 */
function findSessions(procs, agents = AGENTS, windows = process.platform === 'win32') {
  const byPid = new Map(procs.map((p) => [p.pid, p]));
  const found = new Map();
  for (const p of procs) { const a = matchAgent(p.name, p.line, agents); if (a) found.set(p.pid, a); }
  const out = [];
  for (const [pid, agent] of found) {
    if (agent.id === 'claude') continue;   // the collector knows those far better
    const p = byPid.get(pid), seen = new Set([pid]);
    let inside = false, shell = false;
    for (let q = byPid.get(p.ppid); q && !seen.has(q.pid); q = byPid.get(q.ppid)) {
      seen.add(q.pid);
      if (found.has(q.pid)) { inside = true; break; }   // its own launcher, or run by another agent
      if (SHELLS.test(baseName(q.name))) shell = true;
    }
    if (!inside && (windows ? shell : !!p.tty && !/^[?-]+$/.test(p.tty))) out.push({ agent, pid, started: p.started || 0 });
  }
  return out;
}

const toSession = ({ agent, pid, started, cwd }) => ({
  id: `${agent.id}:${pid}`, pid, agent: { id: agent.id, name: agent.name },
  name: cwd ? path.basename(cwd) || cwd : agent.name, cwd: cwd || '',
  kind: 'interactive', status: 'running', since: started, startedAt: started, lastTs: started,
  state: { kind: 'running', label: 'Running', detail: '', from: null },
  ask: '', model: null, context: null, tokens: null, subagents: [],
});

// ---- watching ----
function parsePs(text, now = Date.now()) {
  const out = [];
  for (const l of text.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(?:(?:(\d+)-)?(\d+):)?(\d+):(\d+)\s+(.*)$/.exec(l);
    if (!m) continue;
    const secs = (+m[4] || 0) * 86400 + (+m[5] || 0) * 3600 + +m[6] * 60 + +m[7];
    out.push({ pid: +m[1], ppid: +m[2], tty: m[3], started: now - secs * 1000, name: splitArgs(m[8])[0] || '', line: m[8] });
  }
  return out;
}

async function foldersOf(pids) {
  const out = new Map();
  if (process.platform === 'linux') {
    for (const pid of pids) { try { out.set(pid, fs.readlinkSync(`/proc/${pid}/cwd`)); } catch { /* ended */ } }
  } else if (process.platform === 'darwin' && pids.length) {
    let pid = 0;
    for (const l of (await run('lsof', ['-a', '-d', 'cwd', '-p', pids.join(','), '-Fpn'])).stdout.split('\n')) {
      if (l[0] === 'p') pid = +l.slice(1); else if (l[0] === 'n') out.set(pid, l.slice(1));
    }
  }
  return out;
}

/** Keeps `sessions()` up to date. @param {{ agents?: () => object[], onChange?: () => void }} opts */
function watchAgents({ agents = () => AGENTS, onChange = () => {} } = {}) {
  let list = [], timer = null, child = null, stopped = false, parents = new Map(), waiters = [];
  const started = new Map();   // "ps" counts whole seconds back from now: keep the first answer
  async function take(procs) {
    const found = findSessions(procs, agents());
    const dirs = await foldersOf(found.map((f) => f.pid));
    const next = found.map((f) => {
      const key = `${f.agent.id}:${f.pid}`;
      if (!started.has(key) || Math.abs(started.get(key) - f.started) > 5000) started.set(key, f.started);
      return toSession({ ...f, started: started.get(key), cwd: dirs.get(f.pid) });
    });
    for (const k of started.keys()) if (!next.some((s) => s.id === k)) started.delete(k);
    parents = new Map(procs.map((p) => [p.pid, p.ppid]));
    const changed = JSON.stringify(next) !== JSON.stringify(list);
    list = next;
    if (changed && !stopped) onChange();
    for (const w of waiters.splice(0)) w();
  }
  async function poll() {
    clearTimeout(timer);
    const r = await run('ps', ['-axo', 'pid=,ppid=,tty=,etime=,args=']);
    if (r.ok) await take(parsePs(r.stdout));
    if (!stopped) timer = setTimeout(poll, POLL_MS);
  }
  function startHelper() {
    const script = path.join(__dirname, 'agents.ps1').replace(/app\.asar(?=[\\/])/, 'app.asar.unpacked');   // PowerShell can't read inside the packaged app's archive
    child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, String(process.pid), String(POLL_MS),
      [...agents().map((a) => a.bin), 'node', 'bun', 'deno', 'py', 'python', 'python3'].join(',')], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    child.stdin.on('error', () => {});
    let buf = '';
    child.stdout.setEncoding('utf8').on('data', (d) => {
      buf += d;
      for (let i; (i = buf.indexOf('\n')) >= 0; buf = buf.slice(i + 1)) {
        try { take(JSON.parse(buf.slice(0, i)).map(([pid, ppid, name, line, at]) => ({ pid, ppid, name, line, started: at }))); } catch { /* half a line */ }
      }
    });
    child.on('error', () => {});
    child.on('close', () => { child = null; if (!stopped) timer = setTimeout(startHelper, 5000); });
  }
  const start = () => (process.platform === 'win32' ? startHelper() : poll());
  start();
  return {
    sessions: () => list,
    /** The session a program was started by (a hook, the shell around it), or 0. */
    owner(pid) {
      const seen = new Set();
      for (let p = pid; p && !seen.has(p); p = parents.get(p)) { if (list.some((s) => s.pid === p)) return p; seen.add(p); }
      return 0;
    },
    /** Looks again now instead of at the next turn. */
    refresh: () => new Promise((resolve) => {
      waiters.push(resolve);
      setTimeout(resolve, 2200);
      if (waiters.length > 1) return;
      if (process.platform !== 'win32') poll(); else if (child) child.stdin.write('\n');
    }),
    restart() { if (child) child.kill(); },   // the list of commands changed; "close" starts it again
    stop() { stopped = true; clearTimeout(timer); if (child) child.kill(); },
  };
}

// ---- installed agents, for "New session" ----
/** The agents whose command can be run, Claude Code first. */
async function installedAgents(extra = '') {
  const agents = allAgents(extra);
  let have;
  if (process.platform === 'win32') {
    const dirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
    have = agents.filter((a) => dirs.some((d) => ['.exe', '.cmd', '.ps1'].some((x) => fs.existsSync(path.join(d, a.bin + x)))));
  } else {
    // Asked from the login shell: an app started from the desktop doesn't see nvm, Homebrew and the like.
    const ask = `for b in ${agents.map((a) => a.bin).join(' ')}; do command -v "$b" >/dev/null 2>&1 && echo "found:$b"; done`;
    const r = await run(loginShell().exe, ['-l', '-i', '-c', `exec sh -c '${ask}'`], { timeout: 8000 });
    const names = new Set([...r.stdout.matchAll(/^found:(\S+)/gm)].map((m) => m[1]));
    have = agents.filter((a) => names.has(a.bin));
  }
  if (!have.some((a) => a.id === 'claude')) have.unshift(AGENTS[0]);
  return have.map((a) => ({ id: a.id, name: a.name, takesPrompt: !!a.prompt }));
}

/** What to run for an agent: { name, command: "gemini -i" } with everything that goes before the message. */
function startCommand(id, withPrompt, extra = '') {
  const a = allAgents(extra).find((x) => x.id === (id || 'claude'));
  if (!a) return null;
  return { id: a.id, name: a.name, takesPrompt: !!a.prompt, command: [a.bin, ...(a.start || []), ...(withPrompt && a.prompt ? a.prompt : [])].join(' ') };
}

module.exports = { AGENTS, allAgents, matchAgent, findSessions, parsePs, watchAgents, installedAgents, startCommand, toSession };
