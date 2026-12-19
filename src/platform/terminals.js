'use strict';
// Opening a new terminal window on macOS and Linux, and listing the installed terminals.
// The prompt never reaches a terminal's command line: a launcher script runs the user's login
// shell, which reads the prompt from a private one-off file.
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { findBin, run, shQuote, isFile } = require('./common');

const launchDir = () => path.join(os.homedir(), '.claude', 'agent-dock', 'launch');
const exists = (p) => { try { fs.accessSync(p); return true; } catch { return false; } };

// ---- the launcher ----
function loginShell() {
  let sh = '';
  try { sh = os.userInfo().shell || ''; } catch { /* no passwd entry */ }
  if (!sh || !exists(sh)) sh = process.env.SHELL || '';
  const name = path.basename(sh);
  if (sh && exists(sh) && /^(bash|zsh|fish|sh|dash|ksh)$/.test(name)) return { exe: sh, kind: name === 'fish' ? 'fish' : 'sh' };
  const bash = findBin('bash') || '/bin/sh';
  return { exe: bash, kind: 'sh' };
}

// Runs in the login shell, so the agent is found the way it is in the user's own terminal.
// `bare` starts it without a message, `cmd` goes before one; both are fixed strings from agents.js.
// Arguments: $1 prompt file, $2 the shell to leave open afterwards.
const innerSh = (bare, cmd) => `p=$(cat -- "$1"); rm -f -- "$1"; if [ -n "$p" ]; then ${cmd} "$p"; else ${bare}; fi; exec "$2" -l -i`;
// fish has no $0: the "sh" placeholder is its $argv[1].
const innerFish = (bare, cmd) => `set -l p (cat -- $argv[2] | string collect); rm -f -- $argv[2]; if test -n "$p"; ${cmd} $p; else; ${bare}; end; exec $argv[3] -l -i`;

/** Writes the launcher (and prompt file). Returns the launcher path; both delete themselves. */
function writeLauncher(cwd, prompt, shell = loginShell(), { bare = 'claude', cmd = 'claude' } = {}) {
  const dir = launchDir();
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (const f of fs.readdirSync(dir)) {   // leftovers of terminals that never started
    const p = path.join(dir, f);
    try { if (Date.now() - fs.statSync(p).mtimeMs > 3600e3) fs.unlinkSync(p); } catch { /* in use */ }
  }
  const id = crypto.randomUUID();
  const launcher = path.join(dir, id + '.sh'), pfile = path.join(dir, id + '.prompt');
  // A leading "-" would be read as an option.
  fs.writeFileSync(pfile, (prompt.startsWith('-') ? ' ' : '') + prompt, { mode: 0o600 });
  const inner = (shell.kind === 'fish' ? innerFish : innerSh)(bare, cmd);
  fs.writeFileSync(launcher, `#!/bin/sh\nrm -f -- ${shQuote(launcher)}\ncd -- ${shQuote(cwd)} || exit 1\nexec ${shQuote(shell.exe)} -l -i -c ${shQuote(inner)} sh ${shQuote(pfile)} ${shQuote(shell.exe)}\n`, { mode: 0o700 });
  return launcher;
}

// ---- terminals ----
// Linux: how each one is started with a command. All run `/bin/sh launcher`.
const LINUX = {
  ghostty: { name: 'Ghostty', bin: 'ghostty', args: (c) => ['-e', ...c] },
  kitty: { name: 'kitty', bin: 'kitty', args: (c) => c },
  wezterm: { name: 'WezTerm', bin: 'wezterm', args: (c) => ['start', '--', ...c] },
  alacritty: { name: 'Alacritty', bin: 'alacritty', args: (c) => ['-e', ...c] },
  'gnome-terminal': { name: 'GNOME Terminal', bin: 'gnome-terminal', args: (c) => ['--', ...c] },
  konsole: { name: 'Konsole', bin: 'konsole', args: (c) => ['-e', ...c] },
  'xfce4-terminal': { name: 'Xfce Terminal', bin: 'xfce4-terminal', args: (c) => ['-x', ...c] },
  foot: { name: 'foot', bin: 'foot', args: (c) => c },
  xterm: { name: 'xterm', bin: 'xterm', args: (c) => ['-e', ...c] },
  'xdg-terminal-exec': { name: 'System default (xdg-terminal-exec)', bin: 'xdg-terminal-exec', args: (c) => c },
  'x-terminal-emulator': { name: 'System default (x-terminal-emulator)', bin: 'x-terminal-emulator', args: (c) => ['-e', ...c] },
};
const LINUX_ORDER = ['ghostty', 'kitty', 'wezterm', 'alacritty', 'gnome-terminal', 'konsole', 'xfce4-terminal', 'foot', 'xterm'];

const MAC_APPS = {
  ghostty: { name: 'Ghostty', app: 'Ghostty.app' },
  iterm2: { name: 'iTerm2', app: 'iTerm.app' },
  terminal: { name: 'Terminal', app: 'Terminal.app' },
  kitty: { name: 'kitty', app: 'kitty.app' },
  wezterm: { name: 'WezTerm', app: 'WezTerm.app' },
  alacritty: { name: 'Alacritty', app: 'Alacritty.app' },
};
const MAC_ORDER = ['ghostty', 'iterm2', 'terminal', 'wezterm', 'kitty', 'alacritty'];
const macAppPath = (def) => [`/Applications/${def.app}`, path.join(os.homedir(), 'Applications', def.app), `/System/Applications/Utilities/${def.app}`].find(exists) || null;

/** @returns {{ id: string, name: string }[]} installed terminals, in the order auto-pick prefers them */
function listTerminals() {
  if (process.platform === 'darwin') return MAC_ORDER.filter((id) => macAppPath(MAC_APPS[id])).map((id) => ({ id, name: MAC_APPS[id].name }));
  if (process.platform !== 'linux') return [];
  const ids = [...LINUX_ORDER, 'xdg-terminal-exec', 'x-terminal-emulator'].filter((id) => findBin(LINUX[id].bin));
  return ids.map((id) => ({ id, name: LINUX[id].name }));
}

function linuxAuto() {
  const have = new Set(listTerminals().map((t) => t.id));
  if (have.has('ghostty')) return 'ghostty';
  const env = process.env.TERMINAL && path.basename(process.env.TERMINAL.trim().split(/\s+/)[0]);
  if (env && (LINUX[env] ? have.has(env) : findBin(env))) return env;
  return ['xdg-terminal-exec', 'x-terminal-emulator', ...LINUX_ORDER].find((id) => have.has(id)) || null;
}

const OSA_ITERM = ['on run argv', 'set cmd to text 3 thru -1 of (item 1 of argv)', 'tell application id "com.googlecode.iterm2"', 'activate',
  'create window with default profile command cmd', 'end tell', 'end run'];
const OSA_TERMINAL = ['on run argv', 'set cmd to text 3 thru -1 of (item 1 of argv)', 'tell application id "com.apple.Terminal"', 'activate',
  'do script cmd', 'end tell', 'end run'];
const osa = (lines, ...args) => ({ file: 'osascript', args: [...lines.flatMap((l) => ['-e', l]), ...args.map((a) => 'T:' + a)] });

/**
 * The command that opens a new window running `/bin/sh launcher`.
 * @returns {{ file: string, args: string[], wait?: boolean } | null}
 */
function buildCommand(id, launcher) {
  const cmd = ['/bin/sh', launcher];
  if (process.platform === 'darwin') {
    const def = MAC_APPS[id];
    if (!def) return null;
    if (id === 'iterm2') return { ...osa(OSA_ITERM, `/bin/sh ${shQuote(launcher)}`), wait: true };
    if (id === 'terminal') return { ...osa(OSA_TERMINAL, `/bin/sh ${shQuote(launcher)}`), wait: true };
    // -n: a new instance, so that the arguments are read. Documented by Ghostty for `open --args`.
    const tail = { ghostty: ['-e', ...cmd], kitty: cmd, wezterm: ['start', '--', ...cmd], alacritty: ['-e', ...cmd] }[id];
    return { file: 'open', args: ['-na', def.app.replace(/\.app$/, ''), '--args', ...tail], wait: true };
  }
  const def = LINUX[id];
  const bin = def ? findBin(def.bin) : findBin(id);
  if (!bin) return null;
  return { file: bin, args: (def ? def.args : (c) => ['-e', ...c])(cmd) };   // unknown $TERMINAL: assume -e
}

/** @returns {Promise<{ ok: boolean, message: string }>} */
async function startPosix({ cwd, prompt, terminal, start }) {
  const fail = (message) => ({ ok: false, message });
  let id = terminal || null;
  if (!id) id = process.platform === 'darwin' ? (listTerminals()[0] || {}).id : linuxAuto();
  if (!id) return fail('No supported terminal found. Install Ghostty, or set a terminal in settings');
  if (terminal && !listTerminals().some((t) => t.id === terminal) && !(process.platform === 'linux' && findBin(terminal))) return fail(`The terminal "${terminal}" is not installed`);
  let launcher;
  try { launcher = writeLauncher(cwd, prompt, undefined, start); } catch (e) { return fail(`Could not prepare the session: ${e.message}`); }
  const cmd = buildCommand(id, launcher);
  if (!cmd) { try { fs.unlinkSync(launcher); } catch { /* ok */ } return fail('Could not build the terminal command'); }
  const env = cleanEnv();
  if (cmd.wait) {   // open / osascript report errors through their exit code
    const r = await run(cmd.file, cmd.args, { env, timeout: 15000 });
    return r.ok ? { ok: true, message: '' } : fail(`Could not open the terminal: ${(r.stderr || 'failed').trim().slice(0, 200)}`);
  }
  return new Promise((resolve) => {
    const { spawn } = require('child_process');
    const p = spawn(cmd.file, cmd.args, { detached: true, stdio: 'ignore', env, cwd });
    p.once('error', (e) => resolve(fail(`Could not open the terminal: ${e.message}`)));
    p.once('spawn', () => { p.unref(); resolve({ ok: true, message: '' }); });
  });
}

// Without the marks of a Claude session this app may itself have been started from.
function cleanEnv() {
  const env = { ...process.env };
  if (env.CLAUDECODE) for (const k of Object.keys(env)) if (/^(CLAUDECODE|CLAUDE_PID|CLAUDE_EFFORT|CLAUDE_CODE_(ENTRYPOINT|EXECPATH|SSE_PORT|SESSION_\w+|CHILD_\w+|MESSAGING_\w+|STARTER_\w+))$/.test(k)) delete env[k];
  delete env.ELECTRON_RUN_AS_NODE;
  return env;
}

module.exports = { startPosix, listTerminals, buildCommand, writeLauncher, loginShell, linuxAuto, launchDir };
