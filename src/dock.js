'use strict';
const { esc, model, ctxLevel, ago } = window.UI;
const head = document.getElementById('head');
const tree = document.getElementById('tree');
const panel = document.getElementById('panel');

const NEEDS = new Set(['permission', 'question', 'input', 'asked']);
const dotClass = (kind) => (NEEDS.has(kind) ? 'needs' : kind === 'working' ? 'working' : 'idle');

function stateLine(s, form) {
  const st = s.state;
  const detail = st.detail && !form ? ` · <span class="detail">${esc(st.detail)}</span>` : '';
  const since = st.kind === 'idle' && s.lastTs ? ` · ${ago(s.lastTs)} ago` : '';
  return `<span class="label">${esc(st.label)}</span>${detail}${since}`;
}

// Only running subagents are shown here; finished ones live in the dashboard.
function subNode(a) {
  const lvl = ctxLevel(a.context.pct);
  const act = a.activity
    ? `${esc(a.activity.name)}${a.activity.detail ? ': <span class="detail">' + esc(a.activity.detail) + '</span>' : ''}`
    : 'Thinking';
  return `<li class="sub" title="${esc(a.description)}">
    <div class="row"><span class="dot working"></span><span class="stype">${esc(a.type)}</span><span class="sdesc">${esc(a.description)}</span>
      ${a.model ? `<span class="model">${esc(model(a.model))}</span>` : ''}
      <span class="ctx ${lvl}">${a.context.pct}%</span></div>
    <div class="sact">${act}</div>
  </li>`;
}

function sessionNode(s, state) {
  const lvl = ctxLevel(s.context.pct);
  const running = s.subagents.filter((a) => a.running);
  const subs = running.length ? `<ul class="subs">${running.map(subNode).join('')}</ul>` : '';
  const form = window.Answer.html(s, state, { showAsk: true });
  const tip = `${s.cwd}\n${model(s.model)} · context ${s.context.pct}%\nClick: open terminal · Right-click: details`;
  return `<div class="s${s.needsYou ? ' needs' : ''}" data-id="${esc(s.id)}" title="${esc(tip)}">
    <div class="row"><span class="dot ${dotClass(s.state.kind)}"></span><span class="name">${esc(s.name)}</span>
      ${s.model ? `<span class="model">${esc(model(s.model))}</span>` : ''}<span class="ctx ${lvl}">${s.context.pct}%</span></div>
    <div class="state">${stateLine(s, form)}</div>
    <div class="bar ${lvl}"><i data-pct="${s.context.pct}"></i></div>
    ${form ? `<div class="form">${form}</div>` : ''}
    ${subs}
  </div>`;
}

let last = null;
function render(state) {
  if (!state) return;
  last = state;
  const c = state.counts;
  head.innerHTML = `<span class="title">Agents</span>
    <span class="counts"><b>${c.working}</b> working${c.subagents ? ` · <b>${c.subagents}</b> sub` : ''}${c.needsYou ? ` · <b class="need">${c.needsYou} need you</b>` : ''}</span>`;
  window.Answer.draw(tree, state.sessions.length
    ? state.sessions.map((s) => sessionNode(s, state)).join('')
    : '<div class="empty">No Claude Code sessions running</div>');
  for (const i of tree.querySelectorAll('.bar i[data-pct]')) i.style.width = i.dataset.pct + '%';
}

window.Answer.bind(tree, () => render(last));
// Click: the agent's terminal (a subagent runs inside its agent's). Right-click: the main window.
tree.addEventListener('click', (e) => {
  const el = e.target.closest('.s');
  if (el) window.dock.focusTerminal(el.dataset.id);
});
tree.addEventListener('contextmenu', (e) => {
  const el = e.target.closest('.s');
  if (!el) return;
  e.preventDefault();
  window.dock.openDashboard(el.dataset.id);
});

head.title = 'Open the main window';
head.addEventListener('click', () => window.dock.openDashboard());

window.dock.onState(render);
window.dock.onMode((m) => { document.body.dataset.mode = m; });
window.dock.getState().then(render);

// Report the natural content height (the panel itself is capped by the window height).
function reportHeight() {
  window.dock.reportHeight(head.offsetHeight + tree.scrollHeight + 2 /* borders */ + 20 /* margins */);
}
new MutationObserver(reportHeight).observe(tree, { childList: true, subtree: true });
window.addEventListener('resize', reportHeight);
