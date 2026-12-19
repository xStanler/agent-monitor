'use strict';
// The accent color the user picked. Used by both windows, and by main.js for the tray icon.
(() => {
  const NAMED = {
    orange: { name: 'Orange', hex: '#ff7a1a' },
    blue: { name: 'Blue', hex: '#8fb4ff' },          // the app's first color
    pastel: { name: 'Pastel blue', hex: '#a9ddf3' },
    red: { name: 'Red', hex: '#ff5757' },
  };
  const CARD = [0x19, 0x19, 0x1b];                   // the surface it is read on
  const valid = (v) => /^#[0-9a-f]{6}$/i.test(v || '');
  const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const light = (c) => c.map((v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
    .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
  const contrast = (a, b) => { const [x, y] = [light(a), light(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
  const mix = (c, to, t) => c.map((v) => Math.round(v + (to - v) * t));

  // A color too dark to read on the dark background is lightened until it can be.
  function resolve(value) {
    let c = rgb(NAMED[value]?.hex || (valid(value) ? value : NAMED.orange.hex));
    const picked = c;
    for (let t = 0.05; contrast(c, CARD) < 4.5 && t <= 1; t += 0.05) c = mix(picked, 255, t);
    return { accent: c, hover: mix(c, 255, 0.18), ink: mix(c, 0, 0.9) };
  }
  function apply(value) {
    const css = (c) => `rgb(${c.join(', ')})`;
    for (const [k, c] of Object.entries(resolve(value))) document.documentElement.style.setProperty(k === 'accent' ? '--accent' : '--accent-' + k, css(c));
  }
  const api = { NAMED, valid, resolve, contrast, apply };
  if (typeof module !== 'undefined') module.exports = api; else window.Accent = api;
})();
