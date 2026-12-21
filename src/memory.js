'use strict';
// The memory vault as a graph (data from vault.js): the Memory page, and a section on a session's page.
// Color and shape say what a note is, brightness whether the session used it. The accent stays reserved for "needs you".
// One project is laid out in order: decisions on the left, the log on the right, newest first, everything else below.
// All projects are spread by forces, each on its own shaded area.
(() => {
  const { esc } = window.UI;
  const SVG = 'http://www.w3.org/2000/svg';
  const KINDS = { project: 'Project', decision: 'Decision', log: 'Log entry', lesson: 'Lesson', session: 'Session write-up', home: 'Home', note: 'Note' };
  const SIZE = { project: 11, home: 8 };
  const MAX_LABELS = 60;
  const el = (tag, cls, parent, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; if (parent) parent.append(e); return e; };
  const svg = (tag, attrs, parent) => { const e = document.createElementNS(SVG, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); if (parent) parent.append(e); return e; };
  const cut = (s, n) => (s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s);
  const size = (n) => (n.kind === 'project' ? SIZE.project + Math.min(8, Math.sqrt(n.degree || 0) * 1.4) : SIZE[n.kind] || 6);
  const ROW = 27, SIDE = 150, BELOW = 200;
  const day = (d) => { const t = new Date(String(d).slice(0, 10) + 'T12:00:00'); return isNaN(t) ? '' : t.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }); };

  function columns(nodes, project) {
    const at = new Map(), own = nodes.find((n) => n.kind === 'project' && n.project === project);
    const put = (n, x, y, side) => at.set(n.id, { n, x, y, side });
    const newest = (a, b) => String(b.date).localeCompare(String(a.date));
    const mine = (n, ...kinds) => kinds.includes(n.kind) && n.project === project;
    const left = nodes.filter((n) => mine(n, 'decision')).sort(newest), right = nodes.filter((n) => mine(n, 'log', 'session')).sort(newest);
    const rest = nodes.filter((n) => n !== own && !left.includes(n) && !right.includes(n));
    if (own) put(own, 0, 0, 'below');
    for (const [list, sign] of [[left, -1], [right, 1]]) list.forEach((n, i) => {
      const y = (i - (list.length - 1) / 2) * ROW, tall = Math.max(1, list.length / 2) * ROW;
      put(n, sign * (SIDE - 46 * (y / tall) ** 2), y, sign < 0 ? 'left' : 'right');     // a slight arc around the project
    });
    const per = Math.max(3, Math.min(5, Math.ceil(Math.sqrt(rest.length * 2)))), top = Math.max(left.length, right.length, 3) / 2 * ROW + 52;
    rest.forEach((n, i) => {
      const row = Math.floor(i / per), len = Math.min(per, rest.length - row * per);
      put(n, (i % per - (len - 1) / 2) * BELOW, top + row * 56, 'below');
    });
    for (const p of at.values()) box(p);
    return at;
  }
  // The space a note takes with its name, measured from its center.
  function box(p) {
    const r = size(p.n), w = p.n.label ? (p.n.label.length + (p.side !== 'below' && p.n.date ? 8 : 0)) * 6.4 : 0;
    p.w0 = p.side === 'left' ? r + 12 + w : p.side === 'right' ? r + 6 : Math.max(r, w / 2) + 6;
    p.w1 = p.side === 'right' ? r + 12 + w : p.side === 'left' ? r + 6 : Math.max(r, w / 2) + 6;
    p.up = r + 5;
    p.down = r + (p.side === 'below' && p.n.label ? 21 : 5);
  }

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
      return [n.id, { n, side: 'below', x: p ? p.x : Math.cos(a) * r * (w / h), y: p ? p.y : Math.sin(a) * r, vx: 0, vy: 0 }];
    }));
    const ps = [...at.values()], es = links.map(([a, b]) => [at.get(a), at.get(b)]);
    for (const p of ps) box(p);
    if (ps.length === old.size && ps.every((p) => old.has(p.n.id))) return at;
    const rounds = ps.length > 400 ? 120 : 320, wide = Math.max(1, Math.min(2.6, w / h));
    for (let k = 0; k < rounds; k++) {
      const heat = 1 - k / rounds;
      for (let i = 0; i < ps.length; i++) for (let j = i + 1; j < ps.length; j++) {
        const a = ps[i], b = ps[j], dx = (b.x - a.x) / wide || 0.01, dy = b.y - a.y || 0.01, d2 = dx * dx + dy * dy + 20, push = a.n.kind === 'project' && b.n.kind === 'project' ? 26000 : a.n.project !== b.n.project ? 5200 : 2600, f = push / d2 / Math.sqrt(d2);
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
    blocks(ps);
    return at;
  }
  // Moves whole projects until their shaded areas are clear of each other.
  function blocks(ps) {
    const by = new Map();
    for (const p of ps) { const k = p.n.project || p.n.id; if (by.has(k)) by.get(k).push(p); else by.set(k, [p]); }
    const all = [...by.values()].map((list) => {
      const pad = list.length > 1 ? 22 : 0;
      return { list, x0: Math.min(...list.map((p) => p.x - p.w0)) - pad, x1: Math.max(...list.map((p) => p.x + p.w1)) + pad, y0: Math.min(...list.map((p) => p.y - p.up)) - pad, y1: Math.max(...list.map((p) => p.y + p.down)) + pad };
    });
    const move = (g, dx, dy) => { g.x0 += dx; g.x1 += dx; g.y0 += dy; g.y1 += dy; for (const p of g.list) { p.x += dx; p.y += dy; } };
    for (let k = 0, again = true; k < 300 && again; k++) {
      again = false;
      for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) {
        const a = all[i], b = all[j], ox = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0), oy = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
        if (ox <= 0.5 || oy <= 0.5) continue;
        again = true;
        if (ox < oy) { const s = (b.x0 + b.x1 >= a.x0 + a.x1 ? 1 : -1) * ox / 2; move(a, -s, 0); move(b, s, 0); } else { const s = (b.y0 + b.y1 >= a.y0 + a.y1 ? 1 : -1) * oy / 2; move(a, 0, -s); move(b, 0, s); }
      }
    }
  }
  // Pushes notes whose mark or name would cover another's, along the shorter way out.
  function apart(ps) {
    let moved = false;
    for (let i = 0; i < ps.length; i++) for (let j = i + 1; j < ps.length; j++) {
      const a = ps[i], b = ps[j], dx = b.x - a.x, dy = b.y - a.y;
      const ox = (dx >= 0 ? a.w1 + b.w0 : a.w0 + b.w1) - Math.abs(dx), oy = (dy >= 0 ? a.down + b.up : a.up + b.down) - Math.abs(dy);
      if (ox <= 0.5 || oy <= 0.5) continue;
      moved = true;
      if (ox < oy) { const s = (dx >= 0 ? 1 : -1) * ox / 2; a.x -= s; b.x += s; } else { const s = (dy >= 0 ? 1 : -1) * oy / 2; a.y -= s; b.y += s; }
    }
    return moved;
  }

  const usedText = (n) => (n.used === 'changed' ? 'Changed by this session' : n.used ? 'Read by this session' : '');

  function create(host, { onPick }) {
    const frame = el('div', 'm-graph', host), s = svg('svg', { role: 'group', 'aria-label': 'Notes and the links between them' }, frame);
    const world = svg('g', {}, s), areas = svg('g', { class: 'm-areas' }, world), lines = svg('g', { class: 'm-links' }, world), marks = svg('g', {}, world);
    let at = new Map(), links = [], view = { x: 0, y: 0, k: 1 }, moved = false, picked = null, sig = '', last = null;
    const paintView = () => world.setAttribute('transform', `translate(${view.x} ${view.y}) scale(${view.k})`);

    function fit(all = false) {
      const w = frame.clientWidth, h = frame.clientHeight, ps = [...at.values()];
      if (!w || !ps.length) return;
      const x0 = Math.min(...ps.map((p) => p.x - p.w0)), x1 = Math.max(...ps.map((p) => p.x + p.w1)), y0 = Math.min(...ps.map((p) => p.y - p.up)), y1 = Math.max(...ps.map((p) => p.y + p.down));
      const k = Math.max(all ? 0.3 : 0.8, Math.min(1.15, (w - 40) / (x1 - x0), (h - 40) / (y1 - y0)));
      // Names stay readable: what doesn't fit is reached by dragging, starting at the note that is open.
      const mid = (lo, hi, room, see) => (k * (hi - lo) <= room || see === undefined ? room / 2 - k * (lo + hi) / 2
        : Math.min(20 - k * lo, Math.max(room - 20 - k * hi, room / 2 - k * see)));
      const p = at.get(picked), see = p || (all ? null : [...at.values()][0]);
      view = { k, x: mid(x0, x1, w, see && see.x + (see.w1 - see.w0) / 2), y: mid(y0, y1, h, see?.y) };
      moved = false;
      paintView();
    }
    // Lines leave the project sideways and arrive level, so they don't run through names.
    function curve(p, q) {
      if (q.n.kind === 'project') [p, q] = [q, p];
      if (q.side === 'left' || q.side === 'right') { const m = p.x + (q.x - p.x) * 0.55; return `M${p.x} ${p.y}C${m} ${p.y} ${m} ${q.y} ${q.x} ${q.y}`; }
      const dx = q.x - p.x, dy = q.y - p.y;
      if (p.side !== 'below' || Math.abs(dy) > 2 * Math.abs(dx)) return `M${p.x} ${p.y}Q${p.x + dx * 0.2} ${p.y + dy * 0.7} ${q.x} ${q.y}`;
      return `M${p.x} ${p.y}Q${p.x + dx / 2 - dy * 0.12} ${p.y + dy / 2 + dx * 0.12} ${q.x} ${q.y}`;
    }
    // The outline around a project's notes, rounded by a wide stroke.
    function area(ps) {
      if (ps.length < 2) return;
      const pts = ps.flatMap((p) => [[p.x - p.w0, p.y - p.up], [p.x + p.w1, p.y - p.up], [p.x + p.w1, p.y + p.down], [p.x - p.w0, p.y + p.down]]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
      const half = (list) => { const h = []; for (const p of list) { while (h.length > 1 && (h[h.length - 1][0] - h[h.length - 2][0]) * (p[1] - h[h.length - 2][1]) - (h[h.length - 1][1] - h[h.length - 2][1]) * (p[0] - h[h.length - 2][0]) <= 0) h.pop(); h.push(p); } return h.slice(0, -1); };
      svg('path', { d: 'M' + [...half(pts), ...half(pts.slice().reverse())].map((p) => p.join(' ')).join('L') + 'Z' }, areas);
    }
    function light(id) {      // the note under the mouse, and what it is linked to
      const near = id && new Set([id, ...links.filter((l) => l.includes(id)).flat()]);
      s.classList.toggle('lit', !!id);
      for (const g of marks.children) g.classList.toggle('near', !!near && near.has(g.dataset.id));
      for (const l of lines.children) l.classList.toggle('near', !!id && (l.dataset.a === id || l.dataset.b === id));
    }
    function mark(id) { picked = id; if (!moved && id) fit(); for (const g of marks.children) g.classList.toggle('sel', g.dataset.id === id); }

    function draw(data, session) {
      last = [data, session];
      const next = JSON.stringify([data.nodes, data.links, session]);
      if (next === sig || !frame.clientWidth) return;      // not on the page yet: the observer below draws it
      sig = next;
      const one = data.project && data.nodes.some((n) => n.kind === 'project' && n.project === data.project);
      const all = one || data.nodes.length <= MAX_LABELS;
      const degree = new Map();
      for (const id of data.links.flat()) degree.set(id, (degree.get(id) || 0) + 1);
      const nodes = data.nodes.map((n) => ({ ...n, degree: degree.get(n.id) || 0, label: all || n.kind === 'project' || n.used ? cut(n.kind === 'log' ? n.title.replace(/^[A-Z][\w ]{1,20}: /, '') : n.title, n.kind === 'project' ? 32 : one ? 36 : 26) : '' }));
      const ids = new Set(nodes.map((n) => n.id));
      at = one ? columns(nodes, data.project) : settle(nodes, data.links, new Map([...at].filter(([id]) => ids.has(id))), frame.clientWidth, frame.clientHeight);
      // On a session's page the frame is as tall as its picture needs.
      if (one) frame.style.setProperty('--tall', Math.round(Math.max(...[...at.values()].map((p) => p.y + p.down)) - Math.min(...[...at.values()].map((p) => p.y - p.up)) + 48) + 'px');
      else frame.style.removeProperty('--tall');
      areas.replaceChildren();
      if (!one) for (const p of at.values()) if (p.n.kind === 'project') area([...at.values()].filter((q) => q.n.project === p.n.project));
      links = data.links;
      const focus = marks.contains(document.activeElement) ? document.activeElement.dataset.id : null;
      lines.replaceChildren(); marks.replaceChildren();
      s.classList.toggle('session', !!session);
      for (const [a, b] of links) {
        const p = at.get(a), q = at.get(b), l = svg('path', { d: curve(p, q), class: 'm-link ' + (p.n.kind === 'project' ? q : p).n.kind }, lines);
        l.dataset.a = a; l.dataset.b = b;
        if (p.n.used && q.n.used) l.classList.add('used');
      }
      for (const { n, x, y, side, w0, w1, up, down } of at.values()) {
        const about = [KINDS[n.kind], n.date].filter(Boolean).join(', ');
        const g = svg('g', { class: `m-node ${n.kind}${n.used ? ' ' + n.used : ''}${n.status === 'stale' ? ' stale' : ''}`, transform: `translate(${x} ${y})`, tabindex: 0, role: 'button',
          'aria-label': [n.title, about, usedText(n)].filter(Boolean).join(', ') }, marks);
        g.dataset.id = n.id;
        svg('rect', { class: 'm-hit', x: -w0, y: -Math.max(up, 12), width: w0 + w1, height: Math.max(up, 12) + Math.max(down, 12), rx: 8 }, g);
        if (n.used === 'changed') svg('circle', { class: 'm-ring', r: size(n) + 5 }, g);
        shape(n, g);
        if (n.label) {
          const r = size(n), t = svg('text', side === 'below' ? { y: r + (n.used === 'changed' ? 19 : 16) } : { x: (side === 'left' ? -1 : 1) * (r + 11), y: 4, class: side }, g);
          const date = side !== 'below' && day(n.date);
          const parts = [[n.label, ''], ...(date ? [[date, 'm-date']] : [])];
          for (const [i, [text, cls]] of (side === 'left' ? parts.reverse() : parts).entries()) { const x = svg('tspan', { class: cls, ...(i ? { dx: 8 } : {}) }, t); x.textContent = text; }
        }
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
    function zoom(by, cx = frame.clientWidth / 2, cy = frame.clientHeight / 2) {
      const k = Math.max(0.2, Math.min(3, view.k * by));
      view = { k, x: cx - (cx - view.x) * k / view.k, y: cy - (cy - view.y) * k / view.k };
      moved = true;
      paintView();
    }
    // Plain scrolling belongs to the page. With Ctrl, which is also what a pinch sends, it zooms.
    frame.addEventListener('wheel', (e) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const r = frame.getBoundingClientRect();
      zoom(Math.exp(-e.deltaY * 0.004), e.clientX - r.left, e.clientY - r.top);
    }, { passive: false });

    const idAt = (e) => e.target.closest?.('.m-node')?.dataset.id || null;
    s.addEventListener('click', (e) => { if (!dragged) onPick(idAt(e)); });
    s.addEventListener('keydown', (e) => { if ((e.key === 'Enter' || e.key === ' ') && idAt(e)) { e.preventDefault(); onPick(idAt(e)); } });
    s.addEventListener('pointerover', (e) => light(idAt(e)));
    s.addEventListener('pointerleave', () => light(null));
    s.addEventListener('focusin', (e) => { if (e.target.matches(':focus-visible')) light(idAt(e)); });
    s.addEventListener('focusout', () => light(null));

    const tools = el('div', 'm-tools', frame);
    for (const [t, label, run] of [['+', 'Zoom in', () => zoom(1.25)], ['−', 'Zoom out', () => zoom(0.8)], ['Fit', 'Show everything', () => fit(true)]]) {
      const b = el('button', 'btn', tools, t);
      b.type = 'button'; b.title = label; b.setAttribute('aria-label', label);
      b.addEventListener('click', run);
    }
    new ResizeObserver(() => { if (last && !sig) draw(...last); else if (!moved) fit(); }).observe(frame);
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
