'use strict';
// Reports which window is in front, in the shape src/winwatch.ps1 prints on Windows:
//   { hwnd, pid, cls, zoomed, r: [l,t,r,b], mon: [l,t,r,b], lbtn, tab, esc }
// plus `notch` on macOS: the height of the camera notch strip at the top of that screen, or 0.
// plus `units`: 'dip' (macOS: points, the same as Electron's DIP, no conversion needed) or 'px'
// (X11: physical pixels, to convert with screen.screenToDipRect as on Windows). `cls` is the
// bundle id on macOS and the WM_CLASS name on X11, or _NET_WM_WINDOW_TYPE_DESKTOP / _DOCK for
// the desktop and panels. Fields that can't be known are false / 0. Snapshots arrive when
// something changed. Wayland gives none: compositors don't tell apps about other windows.
const { spawn } = require('child_process');
const { findBin, run } = require('./platform/common');

const EMPTY = (units) => ({ hwnd: 0, pid: 0, cls: '', zoomed: false, r: [0, 0, 0, 0], mon: [0, 0, 0, 0], lbtn: false, tab: false, esc: false, notch: 0, units });

// macOS: one long-lived JXA process. CGWindowListCopyWindowInfo gives bounds and owner pid
// without window titles, so it needs no Accessibility or Screen Recording permission.
const JXA = `
ObjC.import('Cocoa'); ObjC.import('CoreGraphics'); ObjC.import('unistd');
const parent = $.getppid();
function out(s) { $.NSFileHandle.fileHandleWithStandardOutput.writeData($(s + '\\n').dataUsingEncoding($.NSUTF8StringEncoding)); }
function snap() {
  const app = $.NSWorkspace.sharedWorkspace.frontmostApplication;
  const pid = app ? app.processIdentifier : 0;
  const bid = app && app.bundleIdentifier ? ObjC.unwrap(app.bundleIdentifier) : '';
  const list = ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo($.kCGWindowListOptionOnScreenOnly | $.kCGWindowListExcludeDesktopElements, 0))) || [];
  const screens = $.NSScreen.screens, n = screens.count;
  const H = screens.objectAtIndex(0).frame.size.height;   // Cocoa's origin is bottom-left of the primary screen
  const box = (f) => [f.origin.x, H - (f.origin.y + f.size.height), f.origin.x + f.size.width, H - f.origin.y];
  const scr = [];
  for (let i = 0; i < n; i++) {
    const s = screens.objectAtIndex(i);
    let notch = 0;
    try { notch = s.safeAreaInsets.top || 0; } catch (e) { }
    scr.push({ mon: box(s.frame), vis: box(s.visibleFrame), notch: notch });
  }
  const near = (a, b) => Math.abs(a - b) <= 3;
  // Beside a camera notch, a fullscreen window starts below the notch.
  const covers = (r, s) => r[0] <= s.mon[0] && r[2] >= s.mon[2] && r[3] >= s.mon[3] && r[1] <= s.mon[1] + (s.notch ? s.notch + 1 : 0);
  // The frontmost window of the app. In fullscreen that can be a strip with its title bar, above the screen
  // or over its top edge, so a window that fills a screen wins and one outside every screen doesn't count.
  let w = null, r = [0, 0, 0, 0], at = scr[0], full = false;
  for (const x of list) {
    const b = x.kCGWindowBounds;
    if (x.kCGWindowOwnerPID !== pid || x.kCGWindowLayer !== 0 || b.Width <= 1 || b.Height <= 1) continue;
    const q = [b.X, b.Y, b.X + b.Width, b.Y + b.Height], cx = b.X + b.Width / 2, cy = b.Y + b.Height / 2;
    const on = scr.filter((s) => cx >= s.mon[0] && cx < s.mon[2] && cy >= s.mon[1] && cy < s.mon[3])[0];
    if (!on) continue;
    full = covers(q, on);
    if (!w || full) { w = x; r = full ? on.mon : q; at = on; }
    if (full) break;
  }
  // Where the menu bar items right of the notch begin on the main screen: status icons are windows of layer 25.
  let barX = 0;
  for (const x of list) {
    const b = x.kCGWindowBounds;
    if (x.kCGWindowLayer === 25 && b.Y === scr[0].mon[1] && b.X >= scr[0].mon[2] / 2 && (!barX || b.X < barX)) barX = b.X;
  }
  const mon = at.mon, vis = at.vis;
  const zoomed = !!w && near(r[0], vis[0]) && near(r[1], vis[1]) && near(r[2], vis[2]) && near(r[3], vis[3]);
  return { hwnd: w ? w.kCGWindowNumber : 0, pid: pid, cls: bid, zoomed: zoomed, r: r, mon: mon, lbtn: ($.NSEvent.pressedMouseButtons & 1) !== 0, tab: false, esc: false, notch: at.notch, barX: barX, units: 'dip' };
}
let last = '';
while ($.getppid() === parent) {
  try { const s = JSON.stringify(snap()); if (s !== last) { out(s); last = s; } } catch (e) { }
  // Not a plain sleep: NSWorkspace and NSScreen only update while the run loop runs.
  $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(${'${POLL_MS}'} / 1000));
}
`;

function lineReader(stream, onLine) {
  let buf = '';
  stream.setEncoding('utf8').on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); onLine(l); }
  });
}

function startMac(onChange, pollMs = 600) {
  let child = null, stopped = false, fails = 0, timer = null;
  const launch = () => {
    const started = Date.now();
    child = spawn('osascript', ['-l', 'JavaScript', '-e', JXA.replace('${POLL_MS}', String(pollMs))], { stdio: ['ignore', 'pipe', 'ignore'] });
    lineReader(child.stdout, (l) => { if (l.startsWith('{')) { fails = 0; try { onChange(JSON.parse(l)); } catch { /* bad line */ } } });
    child.on('error', () => {});
    child.on('exit', () => {
      child = null;
      if (stopped) return;
      if (Date.now() - started < 3000 && ++fails >= 3) return;   // doesn't run here: give up quietly
      timer = setTimeout(launch, 2000);
    });
  };
  launch();
  return { stop() { stopped = true; clearTimeout(timer); if (child) child.kill(); } };
}

// ---- Linux / X11 ----
const kv = (text, key, re) => { const m = new RegExp(`${key}[^=:\\n]*[=:]\\s*(${re})`).exec(text); return m ? m[1] : ''; };

function startX11(onChange) {
  const xprop = findBin('xprop'), xwininfo = findBin('xwininfo'), xrandr = findBin('xrandr');
  if (!xprop || !xwininfo) return { stop() {} };
  let stopped = false, winId = '', timer = null, last = '';
  const kids = new Set();
  const spawnSpy = (args, onLine) => {
    const c = spawn(xprop, args, { stdio: ['ignore', 'pipe', 'ignore'] });
    kids.add(c); c.on('error', () => {}); c.on('exit', () => kids.delete(c));
    lineReader(c.stdout, onLine);
    return c;
  };
  const emit = (s) => { const j = JSON.stringify(s); if (j !== last) { last = j; onChange(s); } };

  async function monitors() {
    const m = [];
    if (xrandr) for (const l of (await run(xrandr, ['--query'])).stdout.split('\n')) {
      const x = / connected.*?(\d+)x(\d+)\+(\d+)\+(\d+)/.exec(l);
      if (x) m.push([+x[3], +x[4], +x[3] + +x[1], +x[4] + +x[2]]);
    }
    if (!m.length) { const r = (await run(xwininfo, ['-root'])).stdout; m.push([0, 0, +kv(r, 'Width', '\\d+') || 0, +kv(r, 'Height', '\\d+') || 0]); }
    return m;
  }

  async function refresh() {
    if (stopped) return;
    if (!winId || /^0x0$/i.test(winId)) return emit(EMPTY('px'));
    const id = winId;
    const props = (await run(xprop, ['-id', id, '_NET_WM_PID', 'WM_CLASS', '_NET_WM_STATE', '_NET_WM_WINDOW_TYPE'])).stdout;
    const geo = (await run(xwininfo, ['-id', id])).stdout;
    if (id !== winId || !geo) return;
    const x = +kv(geo, 'Absolute upper-left X', '-?\\d+'), y = +kv(geo, 'Absolute upper-left Y', '-?\\d+');
    const w = +kv(geo, 'Width', '\\d+'), h = +kv(geo, 'Height', '\\d+');
    const mons = await monitors();
    const cx = x + w / 2, cy = y + h / 2;
    const mon = mons.find((m) => cx >= m[0] && cx < m[2] && cy >= m[1] && cy < m[3]) || mons[0];
    const state = kv(props, '_NET_WM_STATE', '[^\\n]*'), type = kv(props, '_NET_WM_WINDOW_TYPE', '[^\\n]*');
    const full = /_FULLSCREEN/.test(state);
    const cls = /_TYPE_DESKTOP|_TYPE_DOCK/.test(type) ? (/_TYPE_DESKTOP/.test(type) ? '_NET_WM_WINDOW_TYPE_DESKTOP' : '_NET_WM_WINDOW_TYPE_DOCK')
      : (/"[^"]*",\s*"([^"]*)"/.exec(props) || [])[1] || '';
    emit({ hwnd: parseInt(id, 16) || 0, pid: +kv(props, '_NET_WM_PID', '\\d+') || 0, cls, zoomed: /MAXIMIZED_VERT/.test(state) && /MAXIMIZED_HORZ/.test(state),
      r: full ? mon : [x, y, x + w, y + h], mon, lbtn: false, tab: false, esc: false, units: 'px' });
  }
  const later = () => { clearTimeout(timer); timer = setTimeout(() => refresh().catch(() => {}), 60); };

  let stateSpy = null;
  spawnSpy(['-root', '-spy', '_NET_ACTIVE_WINDOW'], (l) => {
    const id = (/window id # (0x[0-9a-f]+)/i.exec(l) || [])[1];
    if (!id || id === winId) return;
    winId = id;
    if (stateSpy) stateSpy.kill();
    stateSpy = /^0x0$/i.test(id) ? null : spawnSpy(['-id', id, '-spy', '_NET_WM_STATE'], later);   // maximize / fullscreen changes
    later();
  });
  return { stop() { stopped = true; clearTimeout(timer); for (const c of kids) c.kill(); } };
}

/**
 * @param {{ ownPid?: number, onChange: (snap: object) => void, pollMs?: number }} opts
 * @returns {{ stop: () => void }} never throws
 */
function startForegroundWatch({ ownPid, onChange, pollMs } = {}) {
  try {
    if (typeof onChange !== 'function') return { stop() {} };
    if (process.platform === 'darwin') return startMac(onChange, pollMs);
    if (process.platform === 'linux') {
      const wayland = process.env.XDG_SESSION_TYPE === 'wayland' || (!!process.env.WAYLAND_DISPLAY && !process.env.DISPLAY);
      if (wayland || !process.env.DISPLAY) return { stop() {} };
      return startX11(onChange);
    }
  } catch { /* fall through */ }
  return { stop() {} };
}

module.exports = { startForegroundWatch, JXA };
