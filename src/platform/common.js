'use strict';
// Helpers shared by the macOS and Linux code: running programs without ever throwing,
// the process table, tmux, and the environment of another process.
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const EXTRA_BIN = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/snap/bin',
  path.join(os.homedir(), '.local', 'bin'), '/Applications/kitty.app/Contents/MacOS',
  '/Applications/WezTerm.app/Contents/MacOS', '/Applications/Ghostty.app/Contents/MacOS'];

const isFile = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };

/** Full path of a program, looked up on PATH plus the places a GUI app's short PATH misses. */
function findBin(name) {
  const dirs = [...(process.env.PATH || '').split(path.delimiter), ...EXTRA_BIN].filter(Boolean);
  for (const d of dirs) { const p = path.join(d, name); if (isFile(p)) { try { fs.accessSync(p, fs.constants.X_OK); return p; } catch { /* not runnable */ } } }
  return null;
}

/**
 * Runs a program; never throws. `input` goes to stdin (so user text never touches a command line).
 * @returns {Promise<{ ok: boolean, code: number|null, stdout: string, stderr: string, missing?: boolean }>}
 */
function run(file, args, { input, timeout = 8000, env } = {}) {
  return new Promise((resolve) => {
    let out = '', err = '', settled = false, child;
    const done = (r) => { if (!settled) { settled = true; clearTimeout(timer); resolve({ stdout: out, stderr: err, ...r }); } };
    const timer = setTimeout(() => { try { child.kill(); } catch { /* gone */ } done({ ok: false, code: null, stderr: 'timed out' }); }, timeout);
    try { child = spawn(file, args, { stdio: ['pipe', 'pipe', 'pipe'], env: env || process.env }); } catch (e) { return done({ ok: false, code: null, stderr: e.message, missing: true }); }
    child.stdout.setEncoding('utf8').on('data', (d) => { out += d; });
    child.stderr.setEncoding('utf8').on('data', (d) => { err += d; });
    child.on('error', (e) => done({ ok: false, code: null, stderr: e.message, missing: e.code === 'ENOENT' }));
    child.on('close', (code) => done({ ok: code === 0, code }));
    child.stdin.on('error', () => {});
    child.stdin.end(input === undefined ? '' : input);
  });
}

/** pid -> { pid, ppid, tty, comm } for every process. comm is a full path on macOS, a short name on Linux. */
async function processTable() {
  const r = await run('ps', ['-axo', 'pid=,ppid=,tty=,comm=']);
  const table = new Map();
  for (const line of r.stdout.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*?)\s*$/.exec(line);
    if (m) table.set(+m[1], { pid: +m[1], ppid: +m[2], tty: m[3], comm: m[4] });
  }
  return table;
}

/** The process and its ancestors, nearest first. */
function chainOf(table, pid) {
  const out = [], seen = new Set();
  for (let p = pid; p > 1 && table.has(p) && !seen.has(p) && out.length < 40; p = table.get(p).ppid) { seen.add(p); out.push(table.get(p)); }
  return out;
}

/** "/dev/ttys003" for a process that has a terminal, else null. */
function ttyPath(entry) {
  if (!entry || !entry.tty || /^[?-]+$/.test(entry.tty)) return null;
  return entry.tty.startsWith('/') ? entry.tty : '/dev/' + entry.tty;
}

/** A named variable from another process's environment (own processes only). */
async function envOf(pid, names) {
  let text = '';
  try { text = fs.readFileSync(`/proc/${pid}/environ`, 'latin1').split('\0').join('\n'); } catch {
    if (process.platform === 'darwin') text = (await run('ps', ['eww', '-p', String(pid), '-o', 'command='])).stdout.replace(/ (?=[A-Z][A-Z0-9_]*=)/g, '\n');
  }
  const out = {};
  for (const n of names) { const m = new RegExp(`(?:^|\\n)${n}=([^\\n]*)`).exec(text); if (m) out[n] = m[1]; }
  return out;
}

/** Seconds the process has been running, or null. */
async function ageSeconds(pid) {
  const r = await run('ps', ['-o', 'etime=', '-p', String(pid)]);
  const m = /^\s*(?:(?:(\d+)-)?(?:(\d+):)?(\d+):)?(\d+)\s*$/.exec(r.stdout);
  return m ? ((+m[1] || 0) * 86400 + (+m[2] || 0) * 3600 + (+m[3] || 0) * 60 + +m[4]) : null;
}

// ---- tmux ----
// Uses the default tmux server socket; a session on a custom socket (tmux -L / -S) is not found.
/** The tmux pane that holds one of these processes, or null. */
async function tmuxPaneOf(chain) {
  const tmux = findBin('tmux');
  if (!tmux) return null;
  const r = await run(tmux, ['list-panes', '-a', '-F', '#{pane_pid} #{pane_id} #{window_id} #{pane_in_mode} #{pane_dead} #{session_name}']);
  if (!r.ok) return null;
  const pids = new Set(chain.map((e) => e.pid));
  for (const line of r.stdout.split('\n')) {
    const m = /^(\d+) (%\d+) (@\d+) (\d) (\d) (.*)$/.exec(line);
    if (m && pids.has(+m[1])) return { tmux, pid: +m[1], pane: m[2], window: m[3], inMode: m[4] === '1', dead: m[5] === '1', session: m[6] };
  }
  return null;
}

/** Selects the pane; returns the pids of tmux clients that show its session. */
async function tmuxSelect(p) {
  await run(p.tmux, ['select-window', '-t', p.window]);
  const r = await run(p.tmux, ['select-pane', '-t', p.pane]);
  if (!r.ok) return { ok: false, clients: [] };
  const c = await run(p.tmux, ['list-clients', '-F', '#{client_pid} #{client_name} #{session_name}']);
  const all = c.stdout.split('\n').map((l) => /^(\d+) (\S+) (.*)$/.exec(l)).filter(Boolean).map((m) => ({ pid: +m[1], name: m[2], session: m[3] }));
  let shown = all.filter((x) => x.session === p.session);
  if (!shown.length && all.length === 1) {   // one client, showing another session: bring it here
    if ((await run(p.tmux, ['switch-client', '-c', all[0].name, '-t', p.pane])).ok) shown = all;
  }
  return { ok: true, clients: shown.map((x) => x.pid) };
}

/** Types text into a pane. Multi-line text goes in as one bracketed paste, so no line submits early. */
async function tmuxType(p, text) {
  const { tmux, pane } = p;
  if (text.includes('\n')) {
    const buf = 'agentdock-' + process.pid;
    if (!(await run(tmux, ['load-buffer', '-b', buf, '-'], { input: text })).ok) return false;
    const r = await run(tmux, ['paste-buffer', '-p', '-d', '-b', buf, '-t', pane]);
    if (!r.ok) { await run(tmux, ['delete-buffer', '-b', buf]); return false; }
  } else if (!(await run(tmux, ['send-keys', '-t', pane, '-l', '--', text])).ok) return false;
  await new Promise((r) => setTimeout(r, 250));   // Enter after the text was read, not as part of a paste
  return (await run(tmux, ['send-keys', '-t', pane, 'Enter'])).ok;
}

const shQuote = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

module.exports = { findBin, run, processTable, chainOf, ttyPath, envOf, ageSeconds, tmuxPaneOf, tmuxSelect, tmuxType, shQuote, isFile };
