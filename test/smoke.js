'use strict';
// Smoke test: `electron test/smoke.js` (Linux CI: `xvfb-run -a npx electron --no-sandbox test/smoke.js`).
// Loads the real src/main.js with a temp CLAUDE_CONFIG_DIR and temp userData, makes sure nothing is shown,
// no global shortcut is grabbed and no login item is written, waits for every window to load, and fails on
// any main-process exception, renderer crash, failed load or console error. Exit code 0 = ok, 1 = failed.
//   AGENT_MONITOR_APP=<dir or app.asar>   test a built app's code instead of ../src/main.js
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'am-smoke-'));
process.env.CLAUDE_CONFIG_DIR = path.join(tmp, 'claude');
fs.mkdirSync(process.env.CLAUDE_CONFIG_DIR, { recursive: true });

const { app, BrowserWindow, globalShortcut } = require('electron');
app.setPath('userData', path.join(tmp, 'userData'));   // before main.js asks for the single-instance lock

const origError = console.error;
const problems = [];
const fail = (m) => { problems.push(String(m)); origError('[smoke] PROBLEM:', m); };
process.on('uncaughtException', (e) => fail('uncaughtException: ' + (e && e.stack || e)));
process.on('unhandledRejection', (e) => fail('unhandledRejection: ' + (e && e.stack || e)));

// main.js reports helper and collector failures through console.error
console.error = (...a) => { fail('main console.error: ' + a.join(' ').trim()); origError(...a); };

// Nothing may show, grab keys or touch the OS login items.
for (const m of ['show', 'showInactive', 'focus', 'moveTop']) BrowserWindow.prototype[m] = function () { };
globalShortcut.register = () => true;
app.setLoginItemSettings = () => { };
if (!process.argv.includes('--startup')) process.argv.push('--startup');

const appEntry = process.env.AGENT_MONITOR_APP
  ? path.join(process.env.AGENT_MONITOR_APP, 'src', 'main.js')
  : path.join(__dirname, '..', 'src', 'main.js');

app.on('browser-window-created', (_e, win) => {
  const wc = win.webContents;
  wc.on('render-process-gone', (_ev, d) => fail('renderer gone: ' + d.reason));
  wc.on('did-fail-load', (_ev, code, desc, url) => fail(`load failed (${code} ${desc}) ${url}`));
  wc.on('preload-error', (_ev, p, err) => fail(`preload error ${p}: ${err}`));
  wc.on('console-message', (ev) => { if (ev.level === 'error') fail('console error: ' + ev.message); });
});

function finish() {
  const wins = BrowserWindow.getAllWindows();
  const info = `windows=${wins.length} config=${process.env.CLAUDE_CONFIG_DIR}`;
  if (wins.length < 2) fail('expected the main and the floating window, got ' + wins.length);
  const serverJson = path.join(process.env.CLAUDE_CONFIG_DIR, 'agent-dock', 'server.json');
  if (!fs.existsSync(serverJson)) fail('approval server did not start (no server.json)');
  console.log('[smoke]', problems.length ? 'FAILED' : 'OK', info);
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* still in use on Windows */ }
  const code = problems.length ? 1 : 0;
  // quit normally so main.js's will-quit handler stops its helper processes, then force the exit code
  app.once('will-quit', () => setImmediate(() => app.exit(code)));
  setTimeout(() => app.exit(code), 4000).unref();
  app.quit();
}

try { require(appEntry); } catch (e) { fail('main.js threw: ' + (e && e.stack || e)); setTimeout(finish, 0); }

app.whenReady().then(() => {
  const started = Date.now();
  const poll = setInterval(async () => {
    const wins = BrowserWindow.getAllWindows();
    const loaded = wins.length >= 2 && wins.every((w) => !w.webContents.isLoading());
    if (loaded || Date.now() - started > 25000) {
      clearInterval(poll);
      if (!loaded) fail('windows did not finish loading in 25 s');
      // let the collector run a few ticks and the renderers react to state
      setTimeout(finish, 3500);
    }
  }, 200);
});
setTimeout(() => { fail('overall timeout'); finish(); }, 50000).unref();
