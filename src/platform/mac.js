'use strict';
// macOS: finding the app a session runs in, bringing it forward, and typing into it where the
// app offers a safe way to do so. All AppleScript is a fixed string; session data (tty, text,
// ids) arrives as arguments marked "T:" so that a leading "-" is never taken for an option.
const path = require('path');
const { run } = require('./common');

const APPS = {   // by the name of the .app bundle
  'Terminal.app': { id: 'com.apple.Terminal', kind: 'terminal' },
  'iTerm.app': { id: 'com.googlecode.iterm2', kind: 'iterm2' },
  'Ghostty.app': { id: 'com.mitchellh.ghostty', kind: 'ghostty' },
  'kitty.app': { id: 'net.kovidgoyal.kitty', kind: 'kitty' },
  'WezTerm.app': { id: 'com.github.wez.wezterm', kind: 'wezterm' },
};

/** The .app that owns the nearest ancestor which is a GUI app: { path, name, kind, id }. */
function appOf(chain) {
  for (const e of chain) {
    const m = /^(.*?\.app)\/Contents\/MacOS\//.exec(e.comm);
    if (m) { const name = path.basename(m[1]); return { path: m[1], name: name.replace(/\.app$/, ''), ...(APPS[name] || { kind: 'other', id: null }) }; }
  }
  return null;
}

/** osascript with fixed source lines and text arguments. @returns trimmed stdout, or null on failure */
async function osa(lines, args = []) {
  const r = await run('osascript', [...lines.flatMap((l) => ['-e', l]), ...args.map((a) => 'T:' + a)], { timeout: 7000 });
  return r.ok ? r.stdout.trim() : null;
}
const FIND_TTY = (appId, hit) => [
  'on run argv', 'set theTty to text 3 thru -1 of (item 1 of argv)',
  `tell application id "${appId}"`,
  'repeat with w in windows', 'repeat with t in tabs of w', ...hit, 'end repeat', 'end repeat', 'end tell', 'return "none"', 'end run',
];
// Documented dictionaries: Terminal tab has `tty`, `selected`, `busy`; iTerm2 session has `tty` and `write text`.
const TERMINAL_FOCUS = FIND_TTY('com.apple.Terminal', ['if (tty of t) is theTty then', 'set selected of t to true', 'set index of w to 1', 'activate', 'return "ok"', 'end if']);
const ITERM_FOCUS = FIND_TTY('com.googlecode.iterm2', ['repeat with s in sessions of t', 'if (tty of s) is theTty then', 'tell t to select', 'tell s to select', 'tell w to select', 'activate', 'return "ok"', 'end if', 'end repeat']);
const TERMINAL_SEND = ['on run argv', 'set theTty to text 3 thru -1 of (item 1 of argv)', 'set theText to text 3 thru -1 of (item 2 of argv)',
  'tell application id "com.apple.Terminal"', 'repeat with w in windows', 'repeat with t in tabs of w', 'if (tty of t) is theTty then',
  'if busy of t is false then return "idle"',   // a free shell would run the text as a command
  // `do script` adds Return to the same burst, which can count as pasted text: a second one submits it.
  'do script theText in t', 'delay 0.3', 'do script "" in t', 'return "ok"', 'end if', 'end repeat', 'end repeat', 'end tell', 'return "none"', 'end run'];
const ITERM_SEND = ['on run argv', 'set theTty to text 3 thru -1 of (item 1 of argv)', 'set theText to text 3 thru -1 of (item 2 of argv)',
  'tell application id "com.googlecode.iterm2"', 'repeat with w in windows', 'repeat with t in tabs of w', 'repeat with s in sessions of t',
  'if (tty of s) is theTty then', 'tell s to write text theText newline NO', 'delay 0.3', 'tell s to write text (character id 13) newline NO', 'return "ok"', 'end if', 'end repeat', 'end repeat', 'end repeat', 'end tell', 'return "none"', 'end run'];
// Ghostty 1.3+: terminals expose only id, name and working directory (no tty).
const GHOSTTY_LIST = ['set out to ""', 'set tb to tab', 'set lf to linefeed', 'tell application id "com.mitchellh.ghostty"', 'repeat with t in terminals',
  'set out to out & (id of t) & tb & (working directory of t) & tb & (name of t) & lf', 'end repeat', 'end tell', 'return out'];
const GHOSTTY_FOCUS = ['on run argv', 'set theId to text 3 thru -1 of (item 1 of argv)', 'tell application id "com.mitchellh.ghostty"',
  'focus (first terminal whose id is theId)', 'activate', 'end tell', 'return "ok"', 'end run'];
const GHOSTTY_SEND = ['on run argv', 'set theId to text 3 thru -1 of (item 1 of argv)', 'set theText to text 3 thru -1 of (item 2 of argv)',
  'tell application id "com.mitchellh.ghostty"', 'set t to first terminal whose id is theId', 'input text theText to t', 'delay 0.3', 'send key "enter" to t', 'end tell', 'return "ok"', 'end run'];

const norm = (p) => String(p || '').replace(/^file:\/\/[^/]*/, '').replace(/\/+$/, '');

/** Ghostty terminals whose working directory is `cwd`. Few windows, so the list is cheap. */
async function ghosttyMatches(cwd) {
  const out = await osa(GHOSTTY_LIST);
  if (out === null) return null;
  return out.split('\n').map((l) => l.split('\t')).filter((p) => p.length >= 3 && norm(p[1]) === norm(cwd)).map((p) => ({ id: p[0], name: p[2] }));
}
// Claude Code's window title starts with its status mark or says "Claude".
const looksLikeClaude = (title) => /claude|^[\u2733\u2736\u273b\u273d\u2722\u2810\u2802\u00b7*\u25d0-\u25d3]/i.test(title);
const bareTitle = (t) => String(t || '').replace(/^[^\p{L}\p{N}]+/u, '').trim();
/** Of the terminals in the session's folder, the one that shows it: by its name in the title, else the only one with Claude. */
function pickTerminal(hits, name) {
  if (hits.length < 2) return hits[0] || null;
  const want = bareTitle(name);
  const named = want ? hits.filter((h) => bareTitle(h.name) === want) : [];
  if (named.length) return named.length === 1 ? named[0] : null;
  const claude = hits.filter((h) => looksLikeClaude(h.name));
  return claude.length === 1 ? claude[0] : null;
}

/** Brings the app (and where possible the exact tab) forward. */
async function focus({ app, tty, cwd, name }) {
  if (!app) return { ok: false, method: 'none', message: "Couldn't find the terminal app" };
  let detail = '';
  if (app.kind === 'terminal' && tty && await osa(TERMINAL_FOCUS, [tty]) === 'ok') return { ok: true, method: 'terminal-tab', message: 'Opened the tab in Terminal', host: app.name };
  if (app.kind === 'iterm2' && tty && await osa(ITERM_FOCUS, [tty]) === 'ok') return { ok: true, method: 'iterm2-tab', message: 'Opened the tab in iTerm2', host: app.name };
  if (app.kind === 'ghostty') {
    const hits = await ghosttyMatches(cwd);
    const hit = hits && pickTerminal(hits, name);
    if (hit && await osa(GHOSTTY_FOCUS, [hit.id]) === 'ok') return { ok: true, method: 'ghostty-terminal', message: 'Opened the terminal in Ghostty', host: app.name };
    detail = hits === null ? ' (Ghostty scripting is off or older than 1.3)' : hits.length > 1 ? ' (several terminals share this folder)' : '';
  }
  const r = await run('open', [app.path], { timeout: 5000 });
  return r.ok ? { ok: true, method: 'activate-app', message: `Opened ${app.name}${detail}`, host: app.name }
    : { ok: false, method: 'activate-app', message: `Could not open ${app.name}` };
}

/**
 * Types one line into the session's terminal through the app's own scripting.
 * @returns {Promise<{ ok: boolean, message: string } | null>} null when this app has no safe way
 */
async function send({ app, tty, cwd, text }) {
  const noMulti = { ok: false, message: "Can't send several lines to this terminal. Open it to reply" };
  if (!app) return null;
  if (app.kind === 'terminal' && tty) {
    if (text.includes('\n')) return noMulti;
    const r = await osa(TERMINAL_SEND, [tty, text]);
    if (r === 'ok') return { ok: true, message: 'Sent' };
    return { ok: false, message: r === 'idle' ? "Terminal doesn't show Claude running in this tab. Open it to reply" : "Can't type into this terminal. Open it to reply" };
  }
  if (app.kind === 'iterm2' && tty) {
    if (text.includes('\n')) return noMulti;
    return await osa(ITERM_SEND, [tty, text]) === 'ok' ? { ok: true, message: 'Sent' } : { ok: false, message: "Can't type into this terminal. Open it to reply" };
  }
  if (app.kind === 'ghostty') {
    if (text.includes('\n')) return noMulti;
    const hits = await ghosttyMatches(cwd);
    // Without a tty, a terminal is known only by folder and title: type only when that is unambiguous.
    if (!hits || hits.length !== 1 || !looksLikeClaude(hits[0].name)) return { ok: false, message: "Can't tell which Ghostty terminal this is. Open it to reply" };
    return await osa(GHOSTTY_SEND, [hits[0].id, text]) === 'ok' ? { ok: true, message: 'Sent' } : { ok: false, message: "Can't type into this terminal. Open it to reply" };
  }
  return null;
}

// The camera notch of the main screen (the one with the menu bar), in points from its top left corner.
const NOTCH = `ObjC.import('Cocoa'); const s = $.NSScreen.screens.objectAtIndex(0); let top = 0, l = 0, r = 0;
try { top = s.safeAreaInsets.top; l = s.auxiliaryTopLeftArea.size.width; r = s.auxiliaryTopRightArea.size.width; } catch (e) { }
JSON.stringify({ top: top, width: s.frame.size.width, l: l, r: r });`;

/** @returns {Promise<{ top: number, x: number, width: number } | null>} null without a notch */
async function notch() {
  const r = await run('osascript', ['-l', 'JavaScript', '-e', NOTCH], { timeout: 5000 });
  try {
    const n = JSON.parse(r.stdout);
    const width = n.width - n.l - n.r;
    return n.top > 0 && n.l > 0 && n.r > 0 && width > 0 ? { top: n.top, x: n.l, width } : null;
  } catch { return null; }
}

module.exports = { appOf, focus, send, notch, looksLikeClaude, pickTerminal, norm, APPS,
  SCRIPTS: { terminal: [TERMINAL_FOCUS, TERMINAL_SEND], iterm2: [ITERM_FOCUS, ITERM_SEND], ghostty: [GHOSTTY_LIST, GHOSTTY_FOCUS, GHOSTTY_SEND] } };
