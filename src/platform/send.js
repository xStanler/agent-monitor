'use strict';
// macOS and Linux: typing a reply into a session's terminal through a route that names the
// exact pane, tab or window (tmux, kitty, WezTerm, iTerm2, Terminal, Ghostty). There is no route
// that types into "whatever has focus": if none applies, nothing is sent.
const fs = require('fs');
const path = require('path');
const { run, findBin, processTable, chainOf, ttyPath, envOf, ageSeconds, tmuxPaneOf, tmuxType } = require('./common');

const NO_ROUTE = "Can't type into this terminal. Open it to reply";

/** '' when the session file still shows this same, idle session; else the reason not to type. */
async function recheck({ pid, sessionId, file }) {
  let s;
  try { s = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fs.existsSync(file) ? 'Could not read the session file' : 'This session has ended'; }
  if (s.pid !== pid || s.sessionId !== sessionId) return 'This terminal now runs a different session';
  if (s.status !== 'idle') {
    if (s.status === 'waiting') return 'Claude is waiting on a prompt in its terminal; answer it there';
    return `Claude is not ready for a reply (status: ${s.status || 'unknown'})`;
  }
  // A reused pid belongs to a process that started at another time.
  const age = await ageSeconds(pid);
  if (age === null) return 'This session has ended';
  if (s.startedAt && Math.abs((Date.now() - age * 1000) - s.startedAt) > 120000) return 'The process id now belongs to a different program';
  return '';
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function twoStep(typeStep, enterStep) {
  if (!(await typeStep())) return { ok: false, message: NO_ROUTE };   // nothing was sent
  await sleep(250);   // Enter comes after the text was read, not as part of a paste
  return (await enterStep()) ? { ok: true, message: 'Sent' } : { ok: false, message: 'Typed the reply but did not press Enter. Check the terminal' };
}

/** @returns {Promise<{ ok: boolean, message: string }>} */
async function sendPosix({ pid, sessionId, file, text }) {
  const table = await processTable();
  if (!table.has(pid)) return { ok: false, message: 'This session has ended' };
  const chain = chainOf(table, pid);

  // Pick the route first, then look at the session file again right before typing.
  let route = null;
  const pane = await tmuxPaneOf(chain);
  if (pane) {
    if (pane.dead || pane.inMode) return { ok: false, message: 'The tmux pane is in scroll mode. Open it to reply' };
    route = () => tmuxType(pane, text).then((ok) => (ok ? { ok: true, message: 'Sent' } : { ok: false, message: NO_ROUTE }));
  } else {
    const env = await envOf(pid, ['KITTY_WINDOW_ID', 'KITTY_LISTEN_ON', 'WEZTERM_PANE', 'WEZTERM_UNIX_SOCKET']);
    // Terminals opened from kitty or WezTerm inherit these variables, which then name a window
    // the session isn't in. Trust them only when that terminal really is an ancestor.
    const runsIn = (name) => chain.slice(1).some((e) => path.basename(e.comm).toLowerCase().startsWith(name));
    const kitty = runsIn('kitty') && findBin('kitty'), wez = runsIn('wezterm') && findBin('wezterm');
    if (env.KITTY_WINDOW_ID && env.KITTY_LISTEN_ON && kitty && /^\d+$/.test(env.KITTY_WINDOW_ID)) {
      if (text.includes('\n')) return { ok: false, message: "Can't send several lines to this terminal. Open it to reply" };
      const base = ['@', '--to', env.KITTY_LISTEN_ON], match = ['--match', 'id:' + env.KITTY_WINDOW_ID];
      route = () => twoStep(async () => (await run(kitty, [...base, 'send-text', ...match, '--stdin'], { input: text })).ok,
        async () => (await run(kitty, [...base, 'send-key', ...match, 'enter'])).ok);
    } else if (env.WEZTERM_PANE && wez && /^\d+$/.test(env.WEZTERM_PANE)) {
      const e = env.WEZTERM_UNIX_SOCKET ? { ...process.env, WEZTERM_UNIX_SOCKET: env.WEZTERM_UNIX_SOCKET } : process.env;
      route = () => twoStep(async () => (await run(wez, ['cli', 'send-text', '--pane-id', env.WEZTERM_PANE], { input: text, env: e })).ok,
        async () => (await run(wez, ['cli', 'send-text', '--no-paste', '--pane-id', env.WEZTERM_PANE], { input: '\r', env: e })).ok);
    } else if (process.platform === 'darwin') {
      const mac = require('./mac');
      const app = mac.appOf(chain), cwd = cwdOf(file);
      // Ghostty terminals are told apart by folder only, so another session there makes it a guess.
      if (app && app.kind === 'ghostty' && sharesFolder(file, cwd)) return { ok: false, message: 'Several sessions run in this folder. Open the terminal to reply' };
      route = async () => (await mac.send({ app, tty: ttyPath(chain[0]), cwd, text })) || { ok: false, message: NO_ROUTE };
    }
  }
  if (!route) return { ok: false, message: NO_ROUTE };
  const why = await recheck({ pid, sessionId, file });
  if (why) return { ok: false, message: why };
  return route();
}

function cwdOf(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')).cwd || ''; } catch { return ''; }
}

/** Whether another live session has the same working directory. */
const jobOf = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')).jobId || null; } catch { return null; } };
function sharesFolder(file, cwd) {
  const dir = path.dirname(file);
  return fs.readdirSync(dir).some((f) => {
    if (!/^\d+\.json$/.test(f) || f === path.basename(file)) return false;
    const other = path.join(dir, f);
    // A background session (jobId) has no terminal of its own. One you attach to is a second terminal in the
    // folder, which the terminal list itself shows.
    if (cwdOf(other) !== cwd || jobOf(other)) return false;
    try { process.kill(parseInt(f, 10), 0); return true; } catch (e) { return e.code === 'EPERM'; }
  });
}

module.exports = { sendPosix, recheck, sharesFolder, NO_ROUTE };
