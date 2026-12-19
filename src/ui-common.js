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
  // Subagents in the order of a family tree: [{ a, depth, parent }], depth 1 for those the agent started itself.
  // A parent missing from the list is skipped, up to the next one that is in it. Broken or circular parents end at the agent.
  subTree(list, all = list) {
    const shown = new Set(list.map((a) => a.id)), byId = new Map(all.map((a) => [a.id, a])), kids = new Map();
    for (const a of list) {
      const seen = new Set([a.id]);
      let p = a.parentId, own = null;
      while (p && !seen.has(p)) {
        if (shown.has(p) && !own) own = p;        // keep climbing: a circle further up must be noticed
        seen.add(p);
        p = byId.get(p)?.parentId;
      }
      if (p) own = null;
      if (!kids.has(own)) kids.set(own, []);
      kids.get(own).push(a);
    }
    const out = [];
    const walk = (id, depth) => { for (const a of kids.get(id) || []) { out.push({ a, depth, parent: id }); walk(a.id, depth + 1); } };
    walk(null, 1);
    return out;
  },
  // What a running subagent is doing, as [what, details].
  doing(a) {
    if (a.activity) return [a.activity.name, a.activity.detail || ''];
    return [a.waitsFor ? `Waits for ${a.waitsFor} agent${a.waitsFor > 1 ? 's' : ''}` : 'Thinking', ''];
  },
  shortPath(p) {
    if (!p) return '';
    const parts = p.split(/[\\/]/).filter(Boolean);
    return parts.length <= 2 ? p : '…\\' + parts.slice(-2).join('\\');
  },
};
