'use strict';
// Starts an agent in a new window of the user's own terminal.
// macOS and Linux: see platform/terminals.js (Ghostty, iTerm2, Terminal, GNOME Terminal, ...).
// Windows: Windows Terminal with its default profile (Git Bash, PowerShell, ...), or whatever
// terminal Windows is set to use when Windows Terminal isn't installed or isn't the chosen one.
const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { startCommand } = require('./agents');
const { startPosix, listTerminals: listPosixTerminals } = require('./platform/terminals');

const MAX_CHARS = 8000;   // Windows caps a whole command line at 32k
const CONHOST = '{B23D10C0-E52E-411E-9D5B-C09FDF709C7D}';
const PS_GUID = '{61c54bbd-c2c6-5271-96e7-009a87ff44bf}', CMD_GUID = '{0caa0dad-35be-5f56-a8ff-afceeeaa6101}';

const exists = (p) => { try { fs.accessSync(p); return true; } catch { return false; } };
const expand = (s) => s.replace(/%([^%]+)%/g, (m, n) => process.env[n] ?? m);
const onPath = (exe) => (process.env.PATH || '').split(path.delimiter).map((d) => path.join(d, exe)).find(exists) || null;
const gitBash = () => [process.env.ProgramFiles, path.join(process.env.LOCALAPPDATA || '', 'Programs')]
  .map((d) => d && path.join(d, 'Git', 'usr', 'bin', 'bash.exe')).find((p) => p && exists(p)) || null;

// JSON with comments and trailing commas, as Windows Terminal allows.
function parseJsonc(s) {
  const clean = s.replace(/^\uFEFF/, '')
    .replace(/("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (_m, str) => str || '')
    .replace(/("(?:\\.|[^"\\])*")|,(?=\s*[}\]])/g, (_m, str) => str || '');
  return JSON.parse(clean);
}

function defaultProfile() {
  const base = process.env.LOCALAPPDATA || '';
  const files = ['Packages/Microsoft.WindowsTerminal_8wekyb3d8bbwe/LocalState/settings.json',
    'Packages/Microsoft.WindowsTerminalPreview_8wekyb3d8bbwe/LocalState/settings.json',
    'Microsoft/Windows Terminal/settings.json'].map((f) => path.join(base, f));
  for (const f of files) {
    try {
      const j = parseJsonc(fs.readFileSync(f, 'utf8'));
      const list = Array.isArray(j.profiles) ? j.profiles : j.profiles?.list || [];
      const id = String(j.defaultProfile || '').toLowerCase();
      return list.find((p) => String(p.guid || '').toLowerCase() === id || String(p.name || '').toLowerCase() === id) || { guid: id };
    } catch { /* not this edition */ }
  }
  return null;
}

// The shell a Windows Terminal profile runs: { kind: 'bash' | 'powershell' | 'other', exe }
function shellOf(profile) {
  const line = expand(String(profile?.commandline || '')).trim();
  const exe = (/^"([^"]+)"/.exec(line) || /^(.+?\.exe)\b/i.exec(line) || /^(\S+)/.exec(line) || [])[1] || '';
  const name = path.basename(exe).toLowerCase().replace(/\.exe$/, '');
  // System32\bash.exe is WSL, where this computer's Claude sessions don't live.
  if ((name === 'bash' || name === 'git-bash') && !/system32/i.test(exe)) {
    const real = name === 'bash' && exists(exe) ? exe : gitBash();
    if (real) return { kind: 'bash', exe: real };
  }
  if (name === 'powershell' || name === 'pwsh') return { kind: 'powershell', exe };
  if (!line) {
    if (profile?.source === 'Git' && gitBash()) return { kind: 'bash', exe: gitBash() };
    if (profile?.source === 'Windows.Terminal.PowershellCore') return { kind: 'powershell', exe: 'pwsh.exe' };
    if (String(profile?.guid).toLowerCase() === PS_GUID) return { kind: 'powershell', exe: 'powershell.exe' };
  }
  return { kind: 'other', exe: 'cmd.exe', isCmd: name === 'cmd' || String(profile?.guid).toLowerCase() === CMD_GUID };
}

function usesClassicConsole() {
  return new Promise((resolve) => {
    const p = spawn('reg.exe', ['query', 'HKCU\\Console\\%%Startup', '/v', 'DelegationTerminal'], { windowsHide: true });
    let out = '';
    p.stdout.on('data', (d) => { out += d; });
    p.on('error', () => resolve(false));
    p.on('close', () => resolve(out.toUpperCase().includes(CONHOST)));
  });
}

const launchDir = () => path.join(os.homedir(), '.claude', 'agent-dock', 'launch');
const shQuote = (s) => `'${s.replace(/'/g, `'\\''`)}'`;
const psQuote = (s) => `'${s.replace(/['\u2018\u2019\u201a\u201b]/g, (q) => q + q)}'`;

/**
 * The prompt goes into a one-off script, not onto the terminal's command line: Windows Terminal
 * and the shells each split and unquote that line by their own rules. The script deletes itself.
 * The shell stays open after the agent exits, as if its command had been typed into it.
 */
function writeScript(shell, cwd, prompt, start = 'claude') {
  const dir = launchDir();
  fs.mkdirSync(dir, { recursive: true });
  for (const f of fs.readdirSync(dir)) {   // leftovers of terminals that never started
    const p = path.join(dir, f);
    try { if (Date.now() - fs.statSync(p).mtimeMs > 3600e3) fs.unlinkSync(p); } catch { /* in use */ }
  }
  const base = path.join(dir, crypto.randomUUID());
  if (shell.kind === 'bash') {
    const file = base + '.sh';
    // The leading space keeps Git Bash from rewriting "/review" into a Windows path.
    const arg = prompt ? ' ' + shQuote((process.platform === 'win32' ? ' ' : '') + prompt) : '';
    fs.writeFileSync(file, `rm -f -- "$0"\ncd -- ${shQuote(cwd.replace(/\\/g, '/'))} || exit\n${start}${arg}\nexec bash -i -l\n`, { mode: 0o600 });
    return [shell.exe, '-i', '-l', file.replace(/\\/g, '/')];
  }
  if (shell.kind === 'powershell') {
    const file = base + '.ps1';
    const old = !/pwsh/i.test(shell.exe);   // Windows PowerShell doesn't escape quotes for programs
    const text = old ? prompt.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1') : prompt;
    fs.writeFileSync(file, `\uFEFFRemove-Item -LiteralPath $PSCommandPath\r\nSet-Location -LiteralPath ${psQuote(cwd)}\r\n${start}${prompt ? ' ' + psQuote(' ' + text) : ''}\r\n`);
    return [shell.exe, '-NoLogo', '-NoExit', '-ExecutionPolicy', 'Bypass', '-File', file];
  }
  // cmd and anything unknown: a batch file can't carry arbitrary text, so run claude.exe itself.
  const exe = onPath('claude.exe') || path.join(os.homedir(), '.local', 'bin', 'claude.exe');
  if (!exists(exe)) throw new Error('Could not find claude.exe');
  return [exe, ...(prompt ? [' ' + prompt.replace(/\s*\n\s*/g, ' ')] : [])];
}

// Without the marks of a Claude session this app may itself have been started from.
function cleanEnv() {
  const env = { ...process.env };
  if (env.CLAUDECODE) for (const k of Object.keys(env)) if (/^(CLAUDECODE|CLAUDE_PID|CLAUDE_EFFORT|CLAUDE_CODE_(ENTRYPOINT|EXECPATH|SSE_PORT|SESSION_\w+|CHILD_\w+|MESSAGING_\w+|STARTER_\w+))$/.test(k)) delete env[k];
  delete env.ELECTRON_RUN_AS_NODE;
  return env;
}

function run(exe, args, opts) {
  return new Promise((resolve) => {
    const p = spawn(exe, args, { detached: true, stdio: 'ignore', env: cleanEnv(), ...opts });
    p.once('error', (e) => resolve({ ok: false, message: `Could not open the terminal: ${e.message}` }));
    p.once('spawn', () => { p.unref(); resolve({ ok: true, message: '' }); });
  });
}

/** @returns {Promise<{ ok: boolean, message: string }>} */
async function startSession({ cwd, prompt, terminal, agent, otherAgents }) {
  const text = String(prompt || '').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim();
  if (text.length > MAX_CHARS) return { ok: false, message: `The message is too long (${text.length} of ${MAX_CHARS} characters)` };
  try { if (!cwd || !fs.statSync(cwd).isDirectory()) throw 0; } catch { return { ok: false, message: 'Choose a folder that exists' }; }
  const cmd = startCommand(agent, true, otherAgents), bare = startCommand(agent, false, otherAgents);
  if (!cmd) return { ok: false, message: 'Choose an agent' };
  if (text && !cmd.takesPrompt) return { ok: false, message: `${cmd.name} can't be started with a message. Clear it and write it in the terminal` };
  if (process.platform !== 'win32') return startPosix({ cwd, prompt: text, terminal, start: { bare: bare.command, cmd: cmd.command } });
  const start = (text ? cmd : bare).command;
  try {
    const wt = onPath('wt.exe') || [path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'WindowsApps', 'wt.exe')].find(exists);
    if (wt && !(await usesClassicConsole())) {
      let shell = shellOf(defaultProfile());
      // Only claude.exe can be run without a shell; the others are often .cmd files.
      if (shell.kind === 'other' && cmd.id !== 'claude') shell = { kind: 'powershell', exe: 'powershell.exe' };
      const line = writeScript(shell, cwd, text, start);
      // ";" separates Windows Terminal commands unless escaped.
      return await run(wt, ['-w', '-1', 'new-tab', '-d', cwd, ...line].map((a) => a.replace(/;/g, '\\;')), { cwd });
    }
    const bash = gitBash();
    const line = writeScript(bash ? { kind: 'bash', exe: bash } : { kind: 'powershell', exe: 'powershell.exe' }, cwd, text, start);
    return await run(line[0], line.slice(1), { cwd });   // detached: Windows opens its default console
  } catch (e) { return { ok: false, message: e.message || 'Could not open the terminal' }; }
}

const listTerminals = () => (process.platform === 'win32' ? [] : listPosixTerminals());

module.exports = { startSession, listTerminals, parseJsonc, shellOf, defaultProfile, writeScript };
