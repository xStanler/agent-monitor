'use strict';
// macOS only: `electron test/fullscreen-mac.js`. Puts another app in fullscreen, presses the floating window's
// shortcut (its handler, no real key) and asks macOS whether that window is on the screen. Exit code 0 = it is.
// On a Mac with a camera notch the floating window is the island over the notch; ISLAND=0 tests the corner window there.
const { app, BrowserWindow, globalShortcut } = require('electron');
const { spawn, execFileSync } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

if (process.env.AM_OTHER_APP) {
  app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'am-other-')));
  app.whenReady().then(() => { const w = new BrowserWindow({ backgroundColor: '#204060', title: 'Other app' }); w.loadURL('data:text/html,<h1>Other app'); w.on('enter-full-screen', () => console.log('FULL')); w.setFullScreen(true); app.focus({ steal: true }); });
  setTimeout(() => app.exit(0), 45000);
} else {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'am-full-'));
  process.env.CLAUDE_CONFIG_DIR = path.join(tmp, 'claude'); fs.mkdirSync(process.env.CLAUDE_CONFIG_DIR);
  app.setPath('userData', path.join(tmp, 'ud')); app.setLoginItemSettings = () => { };
  if (process.env.ISLAND === '0') { fs.mkdirSync(path.join(tmp, 'ud')); fs.writeFileSync(path.join(tmp, 'ud', 'settings.json'), '{"island":false}'); }
  const island = process.env.ISLAND !== '0';
  if (!process.argv.includes('--startup')) process.argv.push('--startup');
  const keys = {}; globalShortcut.register = (k, f) => { keys[k] = f; return true; };
  const fgm = require('../src/foreground'), start = fgm.startForegroundWatch; let snap = null;
  fgm.startForegroundWatch = (o) => start({ ...o, onChange: (s) => { snap = s; o.onChange(s); } });
  const JXA = `ObjC.import('CoreGraphics');JSON.stringify((ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo($.kCGWindowListOptionOnScreenOnly,0)))||[]).filter(x=>x.kCGWindowOwnerPID===${process.pid}&&x.kCGWindowBounds.Width>250&&x.kCGWindowAlpha>0).map(x=>[x.kCGWindowLayer,x.kCGWindowBounds]))`;
  const onScreen = () => JSON.parse(execFileSync('osascript', ['-l', 'JavaScript', '-e', JXA]).toString());
  const dock = () => BrowserWindow.getAllWindows().find((w) => w.isAlwaysOnTop());
  const shot = (n) => { try { execFileSync('screencapture', ['-x', n + '.png']); } catch { /* not allowed */ } };
  setTimeout(() => { console.log('FAILED: took too long'); process.kill(process.pid, 'SIGKILL'); }, 40000);
  require('../src/main.js');
  app.whenReady().then(async () => {
    let other, ok = false;
    try {
      await wait(4000);
      console.log('desktop:', onScreen().length, 'window(s) of ours on the screen');
      other = spawn(process.execPath, [__filename], { env: { ...process.env, AM_OTHER_APP: '1' } });
      let full = false; other.stdout.on('data', (d) => { if (/FULL/.test(d)) full = true; });
      for (let i = 0; i < 60 && !full; i++) await wait(250);
      await wait(2500);
      console.log('other app fullscreen:', full, 'front window:', JSON.stringify(snap), 'is it the other app:', snap?.pid === other.pid);
      console.log('before the shortcut: visible', dock().isVisible(), 'on screen', JSON.stringify(onScreen()));
      keys['Control+Alt+D'](); await wait(1200);
      // Typing an answer there: the window has to take the keyboard, and the app in front has to stay in front.
      const wc = dock().webContents;
      await wc.executeJavaScript("document.body.insertAdjacentHTML('beforeend','<input id=probe>');window.dock.startTyping();document.getElementById('probe').focus()");
      await wait(1200);
      const typed = dock().isFocused();
      console.log('typing: has the keyboard', typed, 'field focused', await wc.executeJavaScript('document.hasFocus()'), 'on screen', onScreen().length);
      await wc.executeJavaScript("document.getElementById('probe').remove();window.dock.doneTyping()"); await wait(800);
      const seen = onScreen(), notch = snap?.notch || 0;
      // The island opens from the top edge, over the notch. The corner window: macOS would push it below the notch,
      // so the app must place it there itself, or its hover zones miss.
      const placed = !notch || seen.every(([, b]) => b.Y === (island ? 0 : notch + 12));
      console.log('notch', notch, island && notch ? 'island open at the top:' : 'placed below it where the app expects:', placed);
      ok = full && typed && seen.length > 0 && placed;
      console.log('after the shortcut: visible', dock().isVisible(), 'on screen', JSON.stringify(seen)); shot(process.env.SHOT || 'fullscreen');
      keys['Control+Alt+D'](); await wait(800); const gone = island && snap?.notch   // the island's window stays; its shape shrinks back into the notch
        ? await dock().webContents.executeJavaScript('document.body.dataset.mode') === 'island' : onScreen().length === 0; console.log('after the shortcut again, hidden:', gone); ok = ok && gone;
    } catch (e) { console.log('ERROR', e.message); }
    console.log(ok ? 'OK' : 'FAILED'); if (other) other.kill();
    app.once('will-quit', () => setImmediate(() => app.exit(ok ? 0 : 1))); setTimeout(() => app.exit(ok ? 0 : 1), 4000); app.quit();
  });
}
