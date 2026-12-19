'use strict';
// Formatting helpers shared by the dock and the dashboard.
let pressedUntil = 0;
document.addEventListener('pointerdown', () => { pressedUntil = Date.now() + 1500; }, true);
document.addEventListener('pointerup', () => { setTimeout(() => { pressedUntil = 0; }, 0); }, true);

window.UI = {
  // Lists redraw every second. Skip that when nothing changed, or while the mouse button is down:
  // replacing a button between press and release would swallow the click.
  setHtml(el, html) {
    if (Date.now() < pressedUntil || el._html === html) return false;
    el._html = html;
    el.innerHTML = html;
    return true;
  },
  esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  },
  tokens(n) {
    n = Number(n) || 0;
    if (n >= 1e9) return (n / 1e9).toFixed(1) + 'B';
    if (n >= 1e6) return (n / 1e6).toFixed(n >= 1e7 ? 0 : 1) + 'M';
    if (n >= 1e3) return (n / 1e3).toFixed(n >= 1e4 ? 0 : 1) + 'k';
    return String(n);
  },
  ago(ts, now = Date.now()) {
    if (!ts) return '';
    const s = Math.max(0, Math.round((now - ts) / 1000));
    if (s < 60) return s + 's';
    const m = Math.round(s / 60);
    if (m < 60) return m + 'm';
    const h = Math.floor(m / 60);
    if (h < 24) return h + 'h ' + (m % 60) + 'm';
    return Math.floor(h / 24) + 'd';
  },
  model(m) {
    if (!m) return '';
    const x = /claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-|$)/.exec(m);
    if (!x) return m;
    return x[1][0].toUpperCase() + x[1].slice(1) + ' ' + x[2] + (x[3] ? '.' + x[3] : '');
  },
  ctxLevel(pct) { return pct >= 85 ? 'high' : pct >= 60 ? 'mid' : 'low'; },
  shortPath(p) {
    if (!p) return '';
    const parts = p.split(/[\\/]/).filter(Boolean);
    return parts.length <= 2 ? p : '…\\' + parts.slice(-2).join('\\');
  },
};
