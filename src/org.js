// The tree on a session's page, read left to right: the session, then the background sessions it leads and its own
// subagents, then theirs. Every node is joined to its parent. Finished subagents and the free reply field are
// behind buttons; permission prompts and questions always show.
(() => {
  const { esc, model, ctxLevel, subTree, doing } = window.UI;
  const NEEDS = new Set(['permission', 'question', 'input']);
  const openDone = new Set();    // sessions whose finished subagents are listed
  const openReply = new Set();   // sessions whose reply field is open
  const dot = (s) => (s.needsYou ? 'needs' : s.state.kind === 'working' ? 'working' : 'idle');

  // The snapshot only says which type of subagent raised a prompt; its pending call tells them apart.
  function askingSubagent(s) {
    if (!NEEDS.has(s.state.kind) || !s.state.from) return null;
    const same = s.subagents.filter((a) => a.running && a.type === s.state.from);
    if (same.length === 1) return same[0].id;
    const exact = same.filter((a) => a.activity &&
      [a.activity.detail, a.activity.name, `${a.activity.name}: ${a.activity.detail}`].includes(s.state.detail));
    return exact.length === 1 ? exact[0].id : null;
  }

  const item = (card, kids, cls = '') => `<li${cls ? ` class="${cls}"` : ''}>${card}${kids.length ? `<ul class="o-kids">${kids.join('')}</ul>` : ''}</li>`;

  function agentCard(s, a, needs, selected) {
    const [what, detail] = a.running ? doing(a) : ['Finished', ''];
    const now = (needs ? 'Needs you: ' : '') + what + (detail ? ': ' + detail : '') + (a.rounds > 1 ? ` · round ${a.rounds}` : '');
    return `<div class="o-card sub${a.running ? '' : ' done'}${needs ? ' needs' : ''}${selected ? ' sel' : ''}" data-sid="${esc(s.id)}" data-aid="${esc(a.id)}" title="${esc([a.type, a.description, now].filter(Boolean).join('\n'))}">
      <button class="o-name" type="button"><span class="dot ${needs ? 'needs' : a.running ? 'working' : 'done'}"></span><span>${esc(a.type)}</span></button>
      <div class="o-now">${esc(a.running ? now : a.description || now)}</div>
    </div>`;
  }

  // The session's subagents as nested list items, plus the button for the finished ones.
  function agents(s, sel) {
    const all = openDone.has(s.id), asking = askingSubagent(s);
    const is = (a) => !!sel && sel.sid === s.id && sel.aid === a.id;
    const kids = new Map();
    for (const { a, parent } of subTree(s.subagents.filter((a) => a.running || all || is(a)), s.subagents)) {
      if (!kids.has(parent)) kids.set(parent, []);
      kids.get(parent).push(a);
    }
    const build = (parent) => (kids.get(parent) || []).map((a) => item(agentCard(s, a, a.id === asking, is(a)), build(a.id), a.running ? 'live' : ''));
    const done = s.subagents.filter((a) => !a.running).length;
    const more = done ? [`<li><button class="o-more" type="button" data-done="${esc(s.id)}" aria-expanded="${all}">${all ? 'Hide' : 'Show'} ${done} finished</button></li>`] : [];
    return [...build(null), ...more];
  }

  // The selected session is answered at the top of the page, so its card has no form of its own.
  function sessionCard(s, state, selected) {
    const ctx = s.context;
    const form = selected ? '' : window.Answer.html(s, state, { alwaysReply: openReply.has(s.id), showAsk: true });
    return `<div class="o-card${s.needsYou ? ' needs' : ''}${s.state.kind === 'working' ? ' working' : ''}${selected ? ' sel' : ''}" data-sid="${esc(s.id)}" title="${esc([s.name, model(s.model), s.state.label, s.state.detail].filter(Boolean).join('\n'))}">
      <div class="o-head"><button class="o-name" type="button"><span class="dot ${dot(s)}"></span><span>${esc(s.name)}</span></button>${ctx ? `<span class="o-pct num">${ctx.pct}%</span>` : ''}</div>
      <div class="o-foot"><div class="o-now"><span class="o-state">${esc(s.state.label)}</span>${s.state.detail && !form ? ' · ' + esc(s.state.detail) : ''}</div>${!form && !selected && s.canReply ? `<button class="o-more" type="button" data-open-reply="${esc(s.id)}">Reply</button>` : ''}</div>
      ${ctx ? `<div class="bar ${ctxLevel(ctx.pct)}"><i data-w="${ctx.pct}"></i></div>` : ''}
      ${form}
    </div>`;
  }

  // sel: { sid, aid } of what the page is about, outlined in the tree.
  function html(lead, team, state, sel) {
    const node = (s, extra = []) => item(sessionCard(s, state, !!sel && sel.sid === s.id && !sel.aid), [...extra, ...agents(s, sel)],
      s.state.kind === 'working' ? 'live' : '');
    return `<ul class="o-tree">${node(lead, team.map((s) => node(s)))}</ul>`;
  }

  const toggleDone = (sid) => (openDone.has(sid) ? openDone.delete(sid) : openDone.add(sid));
  const showReply = (sid) => openReply.add(sid);
  window.Org = { html, toggleDone, showReply };
})();
