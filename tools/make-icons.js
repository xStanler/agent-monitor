'use strict';
// Draws every app icon from one shape and writes them to assets/.  Run: npx electron tools/make-icons.js
const { app, BrowserWindow } = require('electron');
const fs = require('fs'), path = require('path');
const out = path.join(__dirname, '..', 'assets');
const WORK = '#8fb4ff', NEED = '#f2a93b', INK = '#ededed';

// A ring (watching) with a gap at the upper right, where the "needs you" dot sits.
const C = 512, rad = (d) => d * Math.PI / 180;
function ring(r, w, gapDeg, color) {
  const a = rad(-45 + gapDeg / 2), b = rad(-45 - gapDeg / 2);
  const p = (t) => `${(C + r * Math.cos(t)).toFixed(1)} ${(C + r * Math.sin(t)).toFixed(1)}`;
  return gapDeg
    ? `<path d="M${p(a)}A${r} ${r} 0 1 1 ${p(b)}" fill="none" stroke="${color}" stroke-width="${w}" stroke-linecap="round"/>`
    : `<circle cx="${C}" cy="${C}" r="${r}" fill="none" stroke="${color}" stroke-width="${w}"/>`;
}
const dot = (r, size) => `<circle cx="${C + r * Math.cos(rad(-45))}" cy="${C + r * Math.sin(rad(-45))}" r="${size}" fill="${NEED}"/>`;
const chevron = (s, w) => `<path d="M${C - s * 0.5} ${C - s}L${C + s * 0.62} ${C}L${C - s * 0.5} ${C + s}" fill="none" stroke="${INK}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"/>`;
const tile = `<defs><linearGradient id="g" x2="0" y2="1"><stop stop-color="#2a2a2d"/><stop offset="1" stop-color="#141415"/></linearGradient></defs>
  <rect x="32" y="32" width="960" height="960" rx="216" fill="url(#g)"/><rect x="38" y="38" width="948" height="948" rx="210" fill="none" stroke="#fff" stroke-opacity=".1" stroke-width="12"/>`;
const svg = (body) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">${body}</svg>`;

const large = svg(tile + ring(290, 64, 62, WORK) + dot(290, 82) + chevron(122, 72));
const small = svg(tile + ring(290, 100, 84, WORK) + dot(300, 128) + chevron(104, 104));   // heavier, for 16 to 32 px
const tray = svg(ring(400, 130, 0, WORK) + `<circle cx="${C}" cy="${C}" r="150" fill="${WORK}"/>`);
const trayAlert = svg(ring(390, 130, 92, WORK) + dot(390, 200) + `<circle cx="${C}" cy="${C}" r="150" fill="${WORK}"/>`);
const mark = svg(ring(400, 100, 64, WORK) + dot(400, 120) + chevron(170, 110));

app.whenReady().then(async () => {
  const w = new BrowserWindow({ show: false, width: 100, height: 100 });
  await w.loadURL('data:text/html,<meta charset=utf-8>');
  const png = async (s, size) => Buffer.from((await w.webContents.executeJavaScript(`new Promise((ok, no) => { const i = new Image(); i.onerror = no; i.onload = () => {
    const c = document.createElement('canvas'); c.width = c.height = ${size}; c.getContext('2d').drawImage(i, 0, 0, ${size}, ${size}); ok(c.toDataURL()); };
    i.src = 'data:image/svg+xml;base64,${Buffer.from(s).toString('base64')}'; })`)).split(',')[1], 'base64');
  const save = (n, b) => fs.writeFileSync(path.join(out, n), b);
  save('icon.svg', large); save('mark.svg', mark);
  save('mark-ring.svg', svg(ring(400, 100, 64, WORK) + chevron(170, 110)));   // fullscreen icon: dock.css adds the blinking dot
  save('icon.png', await png(large, 1024));
  for (const [n, s] of [['tray', tray], ['tray-alert', trayAlert]]) {
    save(n + '.png', await png(s, 16)); save(n + '@1.5x.png', await png(s, 24)); save(n + '@2x.png', await png(s, 32));
  }
  const sizes = [16, 20, 24, 32, 40, 48, 64, 128, 256];
  const imgs = await Promise.all(sizes.map((z) => png(z <= 32 ? small : large, z)));
  const head = Buffer.alloc(6 + 16 * sizes.length); head.writeUInt16LE(1, 2); head.writeUInt16LE(sizes.length, 4);
  let at = head.length;
  sizes.forEach((z, i) => { const o = 6 + i * 16; head[o] = head[o + 1] = z % 256; head.writeUInt16LE(1, o + 4); head.writeUInt16LE(32, o + 6); head.writeUInt32LE(imgs[i].length, o + 8); head.writeUInt32LE(at, o + 12); at += imgs[i].length; });
  save('icon.ico', Buffer.concat([head, ...imgs]));
  if (process.env.SHEET) {   // contact sheet for checking the result by eye
    const u = async (s, z) => `<img width=${z} src="data:image/png;base64,${(await png(s, z)).toString('base64')}">`;
    const row = async () => (await u(large, 256)) + (await u(large, 64)) + (await u(large, 48)) + (await u(small, 32)) + (await u(small, 24)) + (await u(small, 16)) + (await u(tray, 32)) + (await u(tray, 16)) + (await u(trayAlert, 32)) + (await u(trayAlert, 16)) + (await u(mark, 32)) + (await u(mark, 18));
    w.setContentSize(860, 580);
    const r = await row();
    await w.webContents.executeJavaScript(`document.body.style.margin=0;document.body.innerHTML=${JSON.stringify(['#f3f3f3', '#202020'].map((c) => `<div style="background:${c};padding:16px;display:flex;gap:18px;align-items:center">${r}</div>`).join(''))}`);
    await new Promise((ok) => setTimeout(ok, 500));
    fs.writeFileSync(process.env.SHEET, (await w.webContents.capturePage()).toPNG());
  }
  app.quit();
});
