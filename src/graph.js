'use strict';
// Live graph of the agents working right now: sessions on the left, then their running subagents, then the subagents of those.
// Nodes and edges are kept by id and patched in place, so hover, focus and clicks survive the updates.
(() => {
  const { model, ctxLevel, subTree, doing } = window.UI;
  const NEEDS = new Set(['permission', 'question', 'input']);
  const MAX_H = 560;
  const SESSION_H = 72;            // three rows
  const SUB_H = 52;                // two rows; three (SESSION_H) when the column is narrow
  const SUB_GAP = 8;
  const GROUP_GAP = 20;
  const MIN_COL = 160;             // narrower columns scroll sideways instead
  const FADE_MS = 200;
  const SVG = 'http://www.w3.org/2000/svg';

  const el = (tag, cls, parent) => {
    const e = document.createElement(tag);
    e.className = cls;
    if (parent) parent.append(e);
    return e;
  };
  const svg = (tag, cls, parent) => {
    const e = document.createElementNS(SVG, tag);
    e.setAttribute('class', cls);
    if (parent) parent.append(e);
    return e;
  };
  const setText = (e, s) => { if (e.textContent !== s) e.textContent = s; };
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const keyOf = (sid, aid) => (aid ? sid + '\n' + aid : sid);

  // The snapshot only says which type of subagent raised a prompt; its pending call tells them apart.
  function askingSubagent(s, subs) {
    if (!NEEDS.has(s.state.kind) || !s.state.from) return null;
    const same = subs.filter((a) => a.type === s.state.from);
    if (same.length === 1) return same[0].id;
    const exact = same.filter((a) => a.activity &&
      [a.activity.detail, a.activity.name, `${a.activity.name}: ${a.activity.detail}`].includes(s.state.detail));
    return exact.length === 1 ? exact[0].id : null;
  }

  function sessionView(s) {
    const st = s.state;
    const needs = NEEDS.has(st.kind);
    let tool = '', rest = st.detail || '';
    if (needs || !rest) { tool = st.label; if (needs && rest) rest = '· ' + rest; }
    else {
      const i = rest.indexOf(': ');
      if (i > 0) { tool = rest.slice(0, i); rest = rest.slice(i + 2); }
    }
    return { name: s.name, desc: '', dot: needs ? 'needs' : st.kind === 'working' ? 'working' : 'idle', needs, tool, rest, full: st.label + (st.detail ? ': ' + st.detail : '') };
  }
  function subView(a, needs) {
    const [what, detail] = doing(a);
    const line = what + (detail ? ': ' + detail : '');
    return {
      name: a.type, desc: a.description || '', dot: needs ? 'needs' : 'working', needs,
      tool: needs ? 'Needs you' : what,
      rest: needs ? '· ' + line : detail,
      full: (needs ? 'Needs you: ' : '') + line,
      round: a.rounds > 1 ? 'Round ' + a.rounds : '',
    };
  }

  function create(container, { onSelect } = {}) {
    const root = el('div', 'ag', container);
    root.setAttribute('role', 'group');
    root.setAttribute('aria-label', 'Agents working right now');
    const empty = el('p', 'ag-empty', root);
    empty.textContent = 'No agents are working right now';
    const canvas = el('div', 'ag-canvas', root);
    const edgesEl = svg('svg', 'ag-edges', canvas);
    edgesEl.setAttribute('aria-hidden', 'true');

    const nodes = new Map();       // key -> { el, parts, ... }
    const edges = new Map();       // subagent key -> { el, paths }
    const seen = new Map();        // subagent key -> order of first appearance
    const timers = new Set();
    let seq = 0;
    let groups = [];               // [{ s, subs }] in display order
    let width = 0;                 // last known width; 0 until the container is on the page
    let scroll = 0;
    let dead = false;

    const later = (fn) => {
      const t = setTimeout(() => { timers.delete(t); fn(); }, FADE_MS);
      timers.add(t);
    };
    const enter = (e) => { e.classList.add('ag-enter'); later(() => e.classList.remove('ag-enter')); };
    const leave = (e) => { e.classList.remove('ag-enter'); e.classList.add('ag-leave'); later(() => e.remove()); };

    function makeNode(key, sid, aid) {
      const b = el('button', 'ag-node ' + (aid ? 'sub' : 'session'));
      b.type = 'button';
      b.dataset.sid = sid;
      if (aid) b.dataset.aid = aid;
      const head = el('span', 'ag-head', b);
      const dot = el('span', 'dot', head);
      const name = el('span', 'ag-name', head);
      const desc = aid ? el('span', 'ag-desc', head) : null;
      const act = el('span', 'ag-act', b);
      const tool = el('span', 'ag-tool', act);
      const rest = document.createTextNode('');
      act.append(rest);
      const meta = el('span', 'ag-meta', b);
      const n = { el: b, dot, name, desc, tool, rest, meta, round: aid ? el('span', 'ag-round', b) : null, model: el('span', 'ag-model', meta), pct: el('span', 'ag-pct num', meta), placed: false };
      nodes.set(key, n);
      enter(b);
      return n;
    }

    function paint(n, v, info, selected) {
      n.needs = v.needs;
      setText(n.name, v.name);
      if (n.desc) { setText(n.desc, v.desc); n.el.classList.toggle('told', !!v.desc); }
      setText(n.tool, v.tool);
      if (n.round) { setText(n.round, v.round); n.el.classList.toggle('looped', !!v.round); }
      const rest = v.rest ? (v.tool ? ' ' : '') + v.rest : '';
      if (n.rest.data !== rest) n.rest.data = rest;
      const m = model(info.model);
      setText(n.model, m);
      n.model.hidden = !m;
      const pct = Math.round(info.context?.pct || 0);
      const lvl = ctxLevel(pct);
      setText(n.pct, pct + '%');
      n.pct.classList.toggle('mid', lvl === 'mid');
      n.pct.classList.toggle('high', lvl === 'high');
      if (n.dotKind !== v.dot) { n.dotKind = v.dot; n.dot.className = 'dot ' + v.dot; }
      n.el.classList.toggle('needs', v.needs);
      n.el.classList.toggle('sel', selected);
      n.el.setAttribute('aria-pressed', String(selected));
      const tip = [v.name, v.desc, v.full, v.round && `${v.round}: it was given more work after finishing`, [m, `context ${pct}%`].filter(Boolean).join(', ')].filter(Boolean).join('\n');
      if (n.tip !== tip) { n.tip = tip; n.el.title = tip; }
    }

    function update(state, sel) {
      if (dead || !state) return;
      const sessions = (state.sessions || []).map((s) => ({ s, subs: (s.subagents || []).filter((a) => a.running) }))
        .filter(({ s, subs }) => subs.length || s.state.kind === 'working' || NEEDS.has(s.state.kind))
        // The snapshot is sorted by urgency, which would make nodes jump. Start time never changes.
        .sort((a, b) => ((a.s.startedAt || 0) - (b.s.startedAt || 0)) || (a.s.id < b.s.id ? -1 : 1));
      for (const { s, subs } of sessions) {
        const fresh = subs.map((a) => a.id).filter((id) => !seen.has(keyOf(s.id, id))).sort();
        for (const id of fresh) seen.set(keyOf(s.id, id), ++seq);
        subs.sort((a, b) => seen.get(keyOf(s.id, a.id)) - seen.get(keyOf(s.id, b.id)));
      }
      for (const g of sessions) g.tree = subTree(g.subs, g.s.subagents);
      groups = sessions;

      const live = new Set();
      let prev = edgesEl;                       // keeps tab order: session, then its subagents
      const put = (sid, aid, v, info) => {
        const key = keyOf(sid, aid);
        live.add(key);
        let n = nodes.get(key);
        if (!n) { n = makeNode(key, sid, aid); prev.after(n.el); }
        paint(n, v, info, !!sel && sel.sid === sid && (sel.aid || null) === aid);
        prev = n.el;
        return n;
      };
      for (const { s, subs, tree } of sessions) {
        const asking = askingSubagent(s, subs);
        put(s.id, null, sessionView(s), s);
        for (const { a } of tree) {
          const n = put(s.id, a.id, subView(a, a.id === asking), a);
          const key = keyOf(s.id, a.id);
          let e = edges.get(key);
          if (!e) {
            const g = svg('g', 'ag-edge', edgesEl);
            e = { el: g, paths: [svg('path', 'ag-line', g), svg('path', 'ag-flow', g)] };
            edges.set(key, e);
            enter(g);
          }
          e.el.classList.toggle('needs', n.needs);
        }
      }
      for (const [key, n] of nodes) if (!live.has(key)) { nodes.delete(key); leave(n.el); }
      for (const [key, e] of edges) if (!live.has(key)) { edges.delete(key); leave(e.el); }
      const ids = new Set((state.sessions || []).map((s) => s.id));
      for (const key of seen.keys()) if (!ids.has(key.split('\n')[0])) seen.delete(key);

      empty.hidden = sessions.length > 0;
      layout(false);
    }

    // still: apply at once, without easing (resize and scroll)
    function layout(still) {
      const w = root.offsetWidth || width;
      if (!w) return;                           // not on the page yet; the observer calls back
      width = w;
      // One column for the sessions and one for each level of subagents. Two columns share the width
      // unevenly, more get equal widths, and when even those are too narrow the graph scrolls sideways.
      const levels = Math.max(1, ...groups.map(({ tree }) => Math.max(0, ...tree.map((t) => t.depth))));
      const gap = Math.round(clamp((w * 0.1) / Math.sqrt(levels), 28, 140));
      const even = Math.max(MIN_COL, Math.floor((w - 16 - gap * levels) / (levels + 1)));
      const sessW = levels === 1 ? Math.round(Math.min((w - gap) * (w < 560 ? 0.46 : 0.4), 360)) : even;
      const compact = levels === 1 && w - sessW - gap >= 340;
      const subH = compact ? SUB_H : SESSION_H;

      // Every node is as tall as all that hangs on it, and sits in the middle of that.
      const roots = groups.map(({ s, tree }) => {
        const root = { key: s.id, h: SESSION_H, kids: [], depth: 0 };
        const at = new Map([[null, root]]);
        for (const { a, depth, parent } of tree) {
          const b = { key: keyOf(s.id, a.id), h: subH, kids: [], depth };
          at.set(a.id, b);
          at.get(parent).kids.push(b);
        }
        const measure = (b) => {
          b.kidsH = b.kids.reduce((sum, k) => sum + measure(k) + SUB_GAP, -SUB_GAP);
          return (b.size = Math.max(b.h, b.kidsH));
        };
        measure(root);
        return root;
      });
      const total = roots.reduce((sum, r) => sum + r.size, 0) + Math.max(0, roots.length - 1) * GROUP_GAP;
      const wide = levels === 1 ? w : even * (levels + 1) + gap * levels;
      const side = wide > w ? 12 : 0;           // room for the scrollbar below
      const viewH = Math.min(total, MAX_H);
      const inner = levels === 1 && total > MAX_H ? w - 16 : wide;   // and for the one on the right

      root.classList.toggle('ag-still', still);
      root.classList.toggle('ag-side', !!side);
      canvas.style.width = inner + 'px';
      canvas.style.height = total + 'px';
      root.style.height = groups.length ? viewH + side + 'px' : '';
      const top = root.scrollTop;
      const hidden = (y, h) => y + h <= top || y >= top + viewH;

      const put = (b, y, from) => {
        const n = nodes.get(b.key);
        const x = b.depth ? sessW + gap + (b.depth - 1) * (even + gap) : 0;
        const bw = !b.depth ? (!b.kids.length && w < 560 ? inner : sessW) : levels === 1 ? inner - x : even;
        // A node stays beside the part of its group that is scrolled into view.
        const mid = (Math.max(y, top) + Math.min(y + b.size, top + viewH)) / 2;
        const ny = Math.round(clamp(mid - b.h / 2, y, y + b.size - b.h));
        if (b.depth) n.el.classList.toggle('compact', compact);
        place(n, x, ny, bw, b.h);
        const cy = ny + b.h / 2;
        if (from) {
          const c = gap / 2;
          const d = `path("M ${from.x} ${from.y} C ${from.x + c} ${from.y} ${x - c} ${cy} ${x} ${cy}")`;
          const e = edges.get(b.key);
          if (e.d !== d) { e.d = d; for (const p of e.paths) p.style.d = d; }
          // No flow towards nodes scrolled out of view: those edges overlap and read as stripes.
          e.el.classList.toggle('away', hidden(ny, b.h));
        }
        let ky = y + Math.round((b.size - b.kidsH) / 2);
        for (const k of b.kids) { put(k, ky, { x: x + bw, y: cy }); ky += k.size + SUB_GAP; }
      };
      let y = 0;
      for (const r of roots) { put(r, y, null); y += r.size + GROUP_GAP; }
    }
    function place(n, x, y, w, h) {
      const st = n.el.style;
      const t = `translate(${x}px, ${y}px)`;
      if (n.t !== t) { n.t = t; st.transform = t; }
      if (n.w !== w) { n.w = w; st.width = w + 'px'; }
      if (n.h !== h) { n.h = h; st.height = h + 'px'; }
    }

    root.addEventListener('click', (e) => {
      const b = e.target.closest('.ag-node');   // Enter and Space arrive here too: nodes are buttons
      if (b && onSelect) onSelect({ sid: b.dataset.sid, aid: b.dataset.aid || null });
    });
    root.addEventListener('scroll', () => {
      if (!root.offsetWidth) return;
      scroll = root.scrollTop;
      layout(true);
    }, { passive: true });

    let shown = false;
    const ro = new ResizeObserver(() => {
      const w = root.offsetWidth;
      if (!w) { shown = false; return; }        // detached or hidden: keep the last layout
      const back = !shown;
      shown = true;
      if (back && scroll) root.scrollTop = scroll;   // detaching resets the scroll position
      if (back || w !== width) layout(true);
    });
    ro.observe(root);

    return {
      update,
      destroy() {
        dead = true;
        ro.disconnect();
        for (const t of timers) clearTimeout(t);
        root.remove();
        nodes.clear(); edges.clear(); seen.clear();
      },
    };
  }

  window.AgentGraph = { create };
})();
