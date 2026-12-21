'use strict';
// The memory vault as a graph (data from vault.js): the Memory page, and a section on a session's page.
// Shape says what a note is, brightness whether the session used it. Accent stays reserved for "needs you".
(() => {
  const { esc } = window.UI;
  const SVG = 'http://www.w3.org/2000/svg';
  const KINDS = { project: 'Project', decision: 'Decision', log: 'Log entry', lesson: 'Lesson', session: 'Session write-up', home: 'Home', note: 'Note' };
  const SIZE = { project: 11, home: 8 };
  const MAX_LABELS = 60;
  const el = (tag, cls, parent, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; if (parent) parent.append(e); return e; };
  const svg = (tag, attrs, parent) => { const e = document.createElementNS(SVG, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); if (parent) parent.append(e); return e; };
  const cut = (s, n) => (s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s);
  const size = (n) => SIZE[n.kind] || 6;

  function shape(n, parent, r = size(n)) {
    if (n.kind === 'decision') return svg('path', { class: 'm-mark', d: `M0 ${-r - 1}L${r + 1} 0L0 ${r + 1}L${-r - 1} 0Z` }, parent);
    if (n.kind === 'lesson') return svg('rect', { class: 'm-mark', x: -r + 0.5, y: -r + 0.5, width: 2 * r - 1, height: 2 * r - 1, rx: 2 }, parent);
    if (n.kind === 'session') return svg('path', { class: 'm-mark', d: `M0 ${-r - 1}L${r + 1} ${r}L${-r - 1} ${r}Z` }, parent);
    return svg('circle', { class: 'm-mark' + (n.kind === 'home' || n.kind === 'note' ? ' open' : ''), r }, parent);
  }

  // Forces, run to rest before anything is drawn. Notes keep their places when the vault changes.
  function settle(nodes, links, old, w, h) {
    const at = new Map(nodes.map((n, i) => {
      const p = old.get(n.id), a = i * 2.39996, r = 26 * Math.sqrt(i + 0.5);   // a sunflower spiral: spread out and always the same
      return [n.id, { n, x: p ? p.x : Math.cos(a) * r * (w / h), y: p ? p.y : Math.sin(a) * r, vx: 0, vy: 0,
        hw: Math.max(size(n), n.label ? n.label.length * 3.3 : 0) + 8, up: size(n) + 5, down: size(n) + (n.label ? 21 : 5) }];
    }));
    const ps = [...at.values()], es = links.map(([a, b]) => [at.get(a), at.get(b)]);
    if (ps.length === old.size && ps.every((p) => old.has(p.n.id))) return at;
    const rounds = ps.length > 400 ? 120 : 320, wide = Math.max(1, Math.min(2.6, w / h));
    for (let k = 0; k < rounds; k++) {
      const heat = 1 - k / rounds;
      for (let i = 0; i < ps.length; i++) for (let j = i + 1; j < ps.length; j++) {
        const a = ps[i], b = ps[j], dx = (b.x - a.x) / wide || 0.01, dy = b.y - a.y || 0.01, d2 = dx * dx + dy * dy + 20, f = 2600 / d2 / Math.sqrt(d2);
        a.vx -= dx * f * wide; a.vy -= dy * f; b.vx += dx * f * wide; b.vy += dy * f;
      }
      for (const [a, b] of es) {
        const dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx / wide, dy) || 1, f = (d - 78) / d * 0.05;
        a.vx += dx * f; a.vy += dy * f; b.vx -= dx * f; b.vy -= dy * f;
      }
      for (const p of ps) {
        p.vx -= p.x * 0.012 / wide; p.vy -= p.y * 0.02;
        const v = Math.hypot(p.vx, p.vy), top = 14 * heat + 0.5;
        if (v > top) { p.vx *= top / v; p.vy *= top / v; }
        p.x += p.vx; p.y += p.vy; p.vx *= 0.6; p.vy *= 0.6;
      }
      apart(ps);
    }
    for (let k = 0; k < 80 && apart(ps); k++);
    return at;
  }
  // Pushes notes whose mark or name would cover another's, along the shorter way out.
  function apart(ps) {
    let moved = false;
    for (let i = 0; i < ps.length; i++) for (let j = i + 1; j < ps.length; j++) {
      const a = ps[i], b = ps[j], dx = b.x - a.x, dy = b.y - a.y;
      const ox = a.hw + b.hw - Math.abs(dx), oy = (dy >= 0 ? a.down + b.up : a.up + b.down) - Math.abs(dy);
      if (ox <= 0.5 || oy <= 0.5) continue;
      moved = true;
      if (ox < oy) { const s = (dx >= 0 ? 1 : -1) * ox / 2; a.x -= s; b.x += s; } else { const s = (dy >= 0 ? 1 : -1) * oy / 2; a.y -= s; b.y += s; }
    }
    return moved;
  }

  const usedText = (n) => (n.used === 'changed' ? 'Changed by this session' : n.used ? 'Read by this session' : '');

  function create(host, { onPick }) {
    const box = el('div', 'm-graph', host), s = svg('svg', { role: 'group', 'aria-label': 'Notes and the links between them' }, box);
    const world = svg('g', {}, s), lines = svg('g', { class: 'm-links' }, world), marks = svg('g', {}, world);
    let at = new Map(), links = [], view = { x: 0, y: 0, k: 1 }, moved = false, picked = null, sig = '', last = null;
    const paintView = () => world.setAttribute('transform', `translate(${view.x} ${view.y}) scale(${view.k})`);

    function fit() {
      const w = box.clientWidth, h = box.clientHeight, ps = [...at.values()];
      if (!w || !ps.length) return;
      const x0 = Math.min(...ps.map((p) => p.x - p.hw)), x1 = Math.max(...ps.map((p) => p.x + p.hw)), y0 = Math.min(...ps.map((p) => p.y - p.up)), y1 = Math.max(...ps.map((p) => p.y + p.down));
      const k = Math.max(0.3, Math.min(1.15, (w - 32) / (x1 - x0), (h - 32) / (y1 - y0)));
      view = { k, x: w / 2 - k * (x0 + x1) / 2, y: h / 2 - k * (y0 + y1) / 2 };
      moved = false;
      paintView();
    }
    function light(id) {      // the note under the mouse, and what it is linked to
      const near = id && new Set([id, ...links.filter((l) => l.includes(id)).flat()]);
      s.classList.toggle('lit', !!id);
      for (const g of marks.children) g.classList.toggle('near', !!near && near.has(g.dataset.id));
      for (const l of lines.children) l.classList.toggle('near', !!id && (l.dataset.a === id || l.dataset.b === id));
    }
    function mark(id) { picked = id; for (const g of marks.children) g.classList.toggle('sel', g.dataset.id === id); }

    function draw(data, session) {
      last = [data, session];
      const next = JSON.stringify([data.nodes, data.links, session]);
      if (next === sig || !box.clientWidth) return;      // not on the page yet: the observer below draws it
      sig = next;
      const all = data.nodes.length <= MAX_LABELS;
      const nodes = data.nodes.map((n) => ({ ...n, label: all || n.kind === 'project' || n.used ? cut(n.kind === 'log' ? n.title.replace(/^[A-Z][\w ]{1,20}: /, '') : n.title, n.kind === 'project' ? 32 : 26) : '' }));
      const ids = new Set(nodes.map((n) => n.id));
      at = settle(nodes, data.links, new Map([...at].filter(([id]) => ids.has(id))), box.clientWidth, box.clientHeight);
      links = data.links;
      const focus = marks.contains(document.activeElement) ? document.activeElement.dataset.id : null;
      lines.replaceChildren(); marks.replaceChildren();
      s.classList.toggle('session', !!session);
      for (const [a, b] of links) {
        const p = at.get(a), q = at.get(b), l = svg('line', { x1: p.x, y1: p.y, x2: q.x, y2: q.y }, lines);
        l.dataset.a = a; l.dataset.b = b;
        if (p.n.used && q.n.used) l.classList.add('used');
      }
      for (const { n, x, y } of at.values()) {
        const about = [KINDS[n.kind], n.date].filter(Boolean).join(', ');
        const g = svg('g', { class: `m-node ${n.kind}${n.used ? ' ' + n.used : ''}${n.status === 'stale' ? ' stale' : ''}`, transform: `translate(${x} ${y})`, tabindex: 0, role: 'button',
          'aria-label': [n.title, about, usedText(n)].filter(Boolean).join(', ') }, marks);
        g.dataset.id = n.id;
        svg('circle', { class: 'm-hit', r: 16 }, g);
        if (n.used === 'changed') svg('circle', { class: 'm-ring', r: size(n) + 5 }, g);
        shape(n, g);
        if (n.label) svg('text', { y: size(n) + (n.used === 'changed' ? 19 : 16) }, g).textContent = n.label;
        svg('title', {}, g).textContent = [n.title, about, usedText(n)].filter(Boolean).join('\n');
        if (n.id === focus) g.focus();
      }
      mark(picked);
      if (!moved) fit();
    }

    let drag = null, dragged = false;
    s.addEventListener('pointerdown', (e) => { dragged = false; if (e.button === 0) drag = { x: e.clientX - view.x, y: e.clientY - view.y, sx: e.clientX, sy: e.clientY, on: false }; });
    s.addEventListener('pointermove', (e) => {
      if (!drag) return;
      if (!drag.on) {
        if (Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) < 5) return;
        drag.on = moved = true;
        s.setPointerCapture(e.pointerId);
        s.classList.add('dragging');
      }
      view.x = e.clientX - drag.x; view.y = e.clientY - drag.y;
      paintView();
    });
    const drop = () => { dragged = !!drag?.on; drag = null; s.classList.remove('dragging'); };
    s.addEventListener('pointerup', drop);
    s.addEventListener('pointercancel', drop);
    function zoom(by, cx = box.clientWidth / 2, cy = box.clientHeight / 2) {
      const k = Math.max(0.2, Math.min(3, view.k * by));
      view = { k, x: cx - (cx - view.x) * k / view.k, y: cy - (cy - view.y) * k / view.k };
      moved = true;
      paintView();
    }
    // Plain scrolling belongs to the page. With Ctrl, which is also what a pinch sends, it zooms.
    box.addEventListener('wheel', (e) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const r = box.getBoundingClientRect();
      zoom(Math.exp(-e.deltaY * 0.004), e.clientX - r.left, e.clientY - r.top);
    }, { passive: false });

    const idAt = (e) => e.target.closest?.('.m-node')?.dataset.id || null;
    s.addEventListener('click', (e) => { if (!dragged) onPick(idAt(e)); });
    s.addEventListener('keydown', (e) => { if ((e.key === 'Enter' || e.key === ' ') && idAt(e)) { e.preventDefault(); onPick(idAt(e)); } });
    s.addEventListener('pointerover', (e) => light(idAt(e)));
    s.addEventListener('pointerleave', () => light(null));
    s.addEventListener('focusin', (e) => { if (e.target.matches(':focus-visible')) light(idAt(e)); });
    s.addEventListener('focusout', () => light(null));

    const tools = el('div', 'm-tools', box);
    for (const [t, label, run] of [['+', 'Zoom in', () => zoom(1.25)], ['−', 'Zoom out', () => zoom(0.8)], ['Fit', 'Show everything', fit]]) {
      const b = el('button', 'btn', tools, t);
      b.type = 'button'; b.title = label; b.setAttribute('aria-label', label);
      b.addEventListener('click', run);
    }
    new ResizeObserver(() => { if (last && !sig) draw(...last); else if (!moved) fit(); }).observe(box);
    return { draw, mark, reset() { at = new Map(); sig = ''; last = null; picked = null; moved = false; } };
  }

  // Just enough Markdown to read a note. Everything is escaped first.
  function noteHtml(text) {
    const inline = (t) => esc(t).replace(/\[\[([^\]|]+)\\?\|([^\]]+)\]\]/g, '$2').replace(/\[\[([^\]]+)\]\]/g, (_, l) => l.split('/').pop())
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/`([^`]+)`/g, '<code>$1</code>');
    let html = '', list = false, code = null;
    const end = () => { if (list) { html += '</ul>'; list = false; } };
    for (const l of text.replace(/<!--[\s\S]*?-->/g, '').split(/\r?\n/)) {
      if (/^\s*```/.test(l)) { if (code === null) { end(); code = ''; } else { html += `<pre>${esc(code)}</pre>`; code = null; } continue; }
      if (code !== null) { code += l + '\n'; continue; }
      const li = /^\s*(?:[-*]|\d+\.)\s+(.*)$/.exec(l), h = /^#+\s+(.*)$/.exec(l);
      if (li) { if (!list) { html += '<ul>'; list = true; } html += `<li>${inline(li[1])}</li>`; continue; }
      end();
      if (h) html += `<h4>${inline(h[1])}</h4>`; else if (l.trim()) html += `<p>${inline(l)}</p>`;
    }
    end();
    return html + (code ? `<pre>${esc(code)}</pre>` : '');
  }

  window.Memory = { create, noteHtml, KINDS, shape, svg };
})();
