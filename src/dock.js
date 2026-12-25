'use strict';
const { esc, model, ctxLevel, ago, subTree, doing } = window.UI;
const head = document.getElementById('head');
const tree = document.getElementById('tree');
const panel = document.getElementById('panel');
const barCount = document.getElementById('bar-count');
let island = null;   // { top, cw, ow, oh } on a Mac with a camera notch, else null

const openTeams = new Set();   // lead sessions whose background sessions are listed
const needed = new Set();      // those with one that needs you: opened once, then your click decides
const NEEDS = new Set(['permission', 'question', 'input', 'asked']);
const dotClass = (kind) => (NEEDS.has(kind) ? 'needs' : kind === 'working' ? 'working' : 'idle');

function stateLine(s, form) {
  const st = s.state;
  const detail = st.detail && !form ? ` · <span class="detail">${esc(st.detail)}</span>` : '';
  const since = st.kind === 'idle' && s.lastTs ? ` · ${ago(s.lastTs)} ago` : st.kind === 'running' && s.since ? ` for ${ago(s.since)}` : '';
  return `<span class="label">${esc(st.label)}</span>${detail}${since}`;
}

// Only running subagents are shown here; finished ones live in the dashboard.
function subNode({ a, depth }) {
  const lvl = a.context ? ctxLevel(a.context.pct) : '';
  const [what, detail] = doing(a);
  const act = `${esc(what)}${detail ? `: <span class="detail">${esc(detail)}</span>` : ''}`;
  return `<li class="sub${depth > 1 ? ' l' + Math.min(depth, 5) : ''}" title="${esc(a.description)}">
    <div class="row"><span class="dot working"></span>${a.type === 'general-purpose' && a.description ? `<span class="stype task">${esc(a.description)}</span>` : `<span class="stype">${esc(a.type)}</span><span class="sdesc">${esc(a.description)}</span>`}
      ${a.model ? `<span class="model">${esc(model(a.model))}</span>` : ''}
      ${a.context ? `<span class="ctx ${lvl}">${a.context.pct}%</span>` : ''}</div>
    <div class="sact">${act}</div>
  </li>`;
}

// A lead and, behind its ☰ button, its background sessions. It opens by itself while one of them needs you.
function teamNode(s, state) {
  const team = state.sessions.filter((x) => x.lead === s.id);
  if (!team.length) return sessionNode(s, state);
  const need = team.filter((x) => x.needsYou).length, busy = team.filter((x) => x.state.kind === 'working').length;
  if (!need) needed.delete(s.id);
  else if (!needed.has(s.id)) { needed.add(s.id); openTeams.add(s.id); }
  const open = openTeams.has(s.id);
  return `${sessionNode(s, state)}<button class="team" data-team="${esc(s.id)}" type="button" aria-expanded="${open}">☰ ${team.length} background session${team.length > 1 ? 's' : ''}${busy ? ` · ${busy} working` : ''}${need ? ` · <span class="need">${need} need you</span>` : ''}</button>
    ${open ? `<div class="subteam">${team.map((x) => sessionNode(x, state, true)).join('')}</div>` : ''}`;
}

function sessionNode(s, state, alwaysReply = false) {
  const ctx = s.context;                  // null: only known to be running
  const lvl = ctx ? ctxLevel(ctx.pct) : '';
  const running = s.subagents.filter((a) => a.running);
  const subs = running.length ? `<ul class="subs">${subTree(running, s.subagents).map(subNode).join('')}</ul>` : '';
  const form = window.Answer.html(s, state, { showAsk: true, alwaysReply });
  const tip = `${s.agent.name}\n${s.cwd ? s.cwd + '\n' : ''}${ctx ? `${model(s.model)} · context ${ctx.pct}%\n` : ''}${s.url ? 'Click: open in the browser' : 'Click: open terminal'} · Right-click: details`;
  return `<div class="s${s.needsYou ? ' needs' : ''}" data-id="${esc(s.id)}" title="${esc(tip)}">
    <div class="row"><span class="dot ${dotClass(s.state.kind)}"></span><span class="name">${esc(s.name)}</span>${s.place ? `<span class="place">${esc(s.place)}</span>` : ''}
      ${s.model ? `<span class="model">${esc(model(s.model))}</span>` : !ctx && s.name !== s.agent.name ? `<span class="model">${esc(s.agent.name)}</span>` : ''}${ctx ? `<span class="ctx ${lvl}">${ctx.pct}%</span>` : ''}</div>
    <div class="state">${stateLine(s, form)}</div>
    ${ctx ? `<div class="bar ${lvl}"><i data-pct="${ctx.pct}"></i></div>` : ''}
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
  barCount.className = c.needsYou ? 'need' : '';
  barCount.innerHTML = c.needsYou ? `<span class="blink"></span>${c.needsYou}` : state.sessions.length ? String(state.sessions.length) : '';
  barCount.parentElement.title = c.needsYou ? `${c.needsYou} need you` : `${state.sessions.length} running`;
  window.Answer.draw(tree, state.sessions.length
    ? state.sessions.filter((s) => !s.lead).map((s) => teamNode(s, state)).join('')
    : '<div class="empty">No agents running</div>');
  for (const i of tree.querySelectorAll('.bar i[data-pct]')) i.style.width = i.dataset.pct + '%';
}

window.Answer.bind(tree, () => render(last));
// Click: the agent's terminal (a subagent runs inside its agent's). Right-click: the main window.
tree.addEventListener('click', (e) => {
  const team = e.target.closest('[data-team]');
  if (team) {
    const id = team.dataset.team;
    openTeams.has(id) ? openTeams.delete(id) : openTeams.add(id);
    render(last);
    return;
  }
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
window.dock.onIsland((info) => {
  island = info;
  if (info) {
    document.body.dataset.layout = 'island';
    for (const k of ['top', 'nw', 'off', 'cw', 'ow', 'oh']) document.body.style.setProperty('--' + k, info[k] + 'px');
  } else delete document.body.dataset.layout;
  reportHeight();
});
window.dock.getState().then(render);
const paint = (s) => window.Accent.apply(s?.accent);
window.dock.onSettings(paint);
window.dock.getSettings().then(paint);

// Report the natural content height (the panel itself is capped by the window height).
function reportHeight() {
  window.dock.reportHeight(island ? island.top + head.offsetHeight + tree.scrollHeight
    : head.offsetHeight + tree.scrollHeight + 2 /* borders */ + 20 /* margins */);
}
new MutationObserver(reportHeight).observe(tree, { childList: true, subtree: true });
window.addEventListener('resize', reportHeight);
