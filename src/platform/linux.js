'use strict';
// Linux: focusing a terminal window under X11. Wayland compositors don't let one app raise
// another's window, so there it can only select a tmux pane.
const path = require('path');
const { findBin, run } = require('./common');

const isWayland = () => process.env.XDG_SESSION_TYPE === 'wayland' || (!!process.env.WAYLAND_DISPLAY && !process.env.DISPLAY);

/** X11 windows { id, pid, title } known to wmctrl or, failing that, xdotool. null when neither exists. */
async function windows(pids) {
  const wmctrl = findBin('wmctrl');
  if (wmctrl) {
    const r = await run(wmctrl, ['-lp']);
    if (!r.ok) return null;
    return r.stdout.split('\n').map((l) => /^(0x[0-9a-f]+)\s+(-?\d+)\s+(\d+)\s+\S+\s?(.*)$/i.exec(l)).filter(Boolean).map((m) => ({ id: m[1], pid: +m[3], title: m[4] }));
  }
  const xdo = findBin('xdotool');
  if (!xdo) return null;
  const out = [];
  for (const pid of pids) {
    const r = await run(xdo, ['search', '--onlyvisible', '--pid', String(pid)]);
    for (const id of r.stdout.split('\n').filter(Boolean)) out.push({ id, pid, title: (await run(xdo, ['getwindowname', id])).stdout.trim() });
  }
  return out;
}

/** Raises the window of the nearest ancestor that has one; several (one terminal process, many windows) are told apart by title. */
async function focusWindow(chain, { name = '', cwd = '' } = {}) {
  if (isWayland()) return { ok: false, method: 'wayland', message: "Can't switch windows on Wayland. Switch to the terminal yourself" };
  if (!process.env.DISPLAY) return { ok: false, method: 'no-display', message: 'No display to find the terminal on' };
  const wins = await windows(chain.map((e) => e.pid));
  if (!wins) return { ok: false, method: 'no-tool', message: 'Install wmctrl or xdotool to switch to the terminal' };
  for (const e of chain) {
    const mine = wins.filter((w) => w.pid === e.pid);
    if (!mine.length) continue;
    const base = path.basename(cwd || '');
    const pick = mine.find((w) => name && w.title.includes(name)) || mine.find((w) => base && w.title.includes(base)) || mine[0];
    const wmctrl = findBin('wmctrl');
    const r = wmctrl ? await run(wmctrl, ['-ia', pick.id]) : await run(findBin('xdotool'), ['windowactivate', pick.id]);
    return r.ok ? { ok: true, method: wmctrl ? 'wmctrl' : 'xdotool', message: mine.length > 1 ? 'Opened the terminal window (it has several, this is the likeliest)' : 'Opened the terminal window', host: path.basename(e.comm), window: { id: pick.id, title: pick.title } }
      : { ok: false, method: 'x11', message: 'The window manager refused to switch' };
  }
  return { ok: false, method: 'no-window', message: "Couldn't find the terminal window" };
}

module.exports = { isWayland, focusWindow, windows };
