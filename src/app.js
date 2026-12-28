'use strict';
const { esc, tokens, ago, model, ctxLevel, shortPath, setHtml, subTree, doing } = window.UI;
const api = window.dock;
const $ = (id) => document.getElementById(id);
const treeEl = $('tree');
const detailEl = $('detail');
const drawer = $('drawer');
const form = $('settings-form');

let state = null;
let detail = null;
let history = null;
let sel = null;                    // { sid, aid|null }
const openFinished = new Set();    // sessions whose finished subagents are expanded
const openTeams = new Set();       // lead sessions whose background sessions are listed
const teamOf = (id) => state.sessions.filter((x) => x.lead === id);
// A background session is listed under its lead: show it when something points at it.
function reveal(sid) {
  const lead = state?.sessions.find((x) => x.id === sid)?.lead;
  if (lead) openTeams.add(lead);
}
let taskOpen = false;
let openPage = '';                 // '' (Home, or the selected agent), 'memory' or 'history'
let flashId = null, flashUntil = 0;

const NEEDS = new Set(['permission', 'question', 'input', 'asked']);
const dotClass = (kind) => (NEEDS.has(kind) ? 'needs' : kind === 'working' ? 'working' : 'idle');
const clock = (ts) => {
  const d = new Date(ts);
  return [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, '0')).join(':');
};
const dur = (ms) => {
  if (ms < 1000) return ms + 'ms';
  const s = Math.round(ms / 1000);
  if (s < 60) return s + 's';
  if (s < 3600) return Math.floor(s / 60) + 'm ' + String(s % 60).padStart(2, '0') + 's';
  return Math.floor(s / 3600) + 'h ' + String(Math.floor((s % 3600) / 60)).padStart(2, '0') + 'm';
};

// ---------- top bar ----------
function renderTop() {
  const c = state.counts;
  $('summary').innerHTML =
    `<b class="num">${c.sessions}</b> agents · <b class="num">${c.working}</b> working` +
    (c.subagents ? ` · <b class="num">${c.subagents}</b> subagents` : '') +
    (c.needsYou ? ` · <b class="num need">${c.needsYou}</b> <span class="need">need you</span>` : '');
  const u = state.usage;
  if (u && isCombined(u)) {
    $('today').innerHTML = `<span class="num">${tokens(u.today.total)}</span> tokens today`;
    $('today').title = sourceLines(u).join('\n');
  } else {
    $('today').innerHTML = `<span class="num">${tokens(state.today.total)}</span> tokens today`;
    $('today').title = `On this computer\nInput ${tokens(state.today.input)} · Output ${tokens(state.today.output)}\nCache read ${tokens(state.today.cacheRead)} · Cache write ${tokens(state.today.cacheWrite)}`;
  }
  const lim = state.limits;
  const el = $('limits');
  const parts = [];
  const from = lim?.account ? 'From your Claude account' : 'As Claude Code last saw it on this computer';
  if (lim?.fiveHour) parts.push(limitHtml('5h', lim.fiveHour, from));
  if (lim?.sevenDay) parts.push(limitHtml('Week', lim.sevenDay, from));
  el.hidden = !parts.length;
  el.innerHTML = parts.join('');
  for (const i of el.querySelectorAll('i[data-w]')) i.style.width = i.dataset.w + '%';
  $('src-dir').textContent = state.claudeDir || '~/.claude';
}
function limitHtml(label, w, from) {
  const pct = Math.round(w.pct);
  const resets = (w.resetsAt ? `Resets ${new Date(w.resetsAt).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })}\n` : '') + from;
  return `<span class="lim" title="${esc(resets)}">${label} <span class="mini${pct >= 85 ? ' high' : ''}"><i data-w="${pct}"></i></span><span class="num">${pct}%</span></span>`;
}

// ---------- tree ----------
function sessionNode(s) {
  const team = teamOf(s.id);
  const open = openTeams.has(s.id);
  const need = team.filter((x) => x.needsYou).length, busy = team.filter((x) => x.state.kind === 'working').length;
  const ctx = s.context;   // null: only known to be running
  const lvl = ctx ? ctxLevel(ctx.pct) : '';
  const isSel = sel && sel.sid === s.id && !sel.aid;
  const st = s.state;
  const running = s.subagents.filter((a) => a.running);
  const done = s.subagents.filter((a) => !a.running);
  const showDone = openFinished.has(s.id);
  const subs = running.length || done.length
    ? `<div class="subs">${subTree(running, s.subagents).map((t) => subNode(s, t.a, t.depth)).join('')}${showDone ? done.map((a) => subNode(s, a)).join('') : ''}
        ${done.length ? `<button class="more" data-more="${esc(s.id)}" type="button">${showDone ? 'Hide' : 'Show'} ${done.length} finished</button>` : ''}</div>`
    : '';
  return `<div class="group">
    <div class="node s${isSel ? ' sel' : ''}" data-sid="${esc(s.id)}" title="${esc([s.name, model(s.model) || s.agent.name, 'Right-click to open its terminal'].join('\n'))}">
      <span class="dot ${dotClass(st.kind)}"></span>
      <div class="n-body">
        <div class="n-line"><span class="n-name">${esc(s.name)}</span>${s.place && !s.lead ? `<span class="place">${esc(s.place)}</span>` : ''}${ctx ? `<span class="n-pct num ${lvl}">${ctx.pct}%</span>` : ''}</div>
        ${s.lead && st.kind === 'idle' ? '' : `<div class="n-state"><span class="lbl${s.needsYou ? ' needs' : ''}">${esc(st.label)}</span>${st.detail ? ' · ' + esc(st.detail) : st.kind === 'running' && s.since ? ' for ' + ago(s.since) : ''}</div>`}
        ${ctx ? `<div class="bar ${lvl}"><i data-w="${ctx.pct}"></i></div>` : ''}
      </div>
    </div>
    ${subs}
    ${team.length ? `<button class="more team" data-team="${esc(s.id)}" type="button" aria-expanded="${open}">☰ ${plural(team.length, 'background session')}${busy ? ` · ${busy} working` : ''}${need ? ` · <span class="needs">${need} need you</span>` : ''}</button>
    ${open ? `<div class="subs">${team.map(sessionNode).join('')}</div>` : ''}` : ''}
  </div>`;
}
function subNode(s, a, depth = 1) {
  const isSel = sel && sel.sid === s.id && sel.aid === a.id;
  return `<div class="node a ${a.running ? 'running' : 'done'}${depth > 1 ? ' l' + Math.min(depth, 5) : ''}${isSel ? ' sel' : ''}" data-sid="${esc(s.id)}" data-aid="${esc(a.id)}" title="${esc(a.description)}">
    <span class="dot ${a.running ? 'working' : 'done'}"></span>
    <div class="n-body"><div class="n-line">
      <span class="a-type">${esc(a.type)}</span><span class="a-desc">${esc(a.description)}</span>
      <span class="a-pct num ${a.running && a.context ? ctxLevel(a.context.pct) : ''}">${a.running ? (a.context ? a.context.pct + '%' : '') : esc(model(a.model))}</span>
    </div></div>
  </div>`;
}
function renderTree() {
  const scroll = treeEl.scrollTop;
  setHtml(treeEl, `<button class="node home${sel || openPage ? '' : ' sel'}" data-home type="button">Home</button>
    <button class="node home${openPage === 'history' ? ' sel' : ''}" data-history type="button">History</button>
    <button class="node home last${openPage === 'memory' ? ' sel' : ''}" data-memory type="button">Memory</button>` + (state.sessions.length
    ? state.sessions.filter((s) => !s.lead).map(sessionNode).join('')
    : '<div class="empty-tree">No agents are running. Start one in a terminal, or press New session.</div>'));
  for (const i of treeEl.querySelectorAll('.bar i[data-w]')) i.style.width = i.dataset.w + '%';
  if (flashId && Date.now() < flashUntil) treeEl.querySelector(`.node.s[data-sid="${CSS.escape(flashId)}"]`)?.classList.add('flash');
  treeEl.scrollTop = scroll;
}

treeEl.addEventListener('click', (e) => {
  const team = e.target.closest('[data-team]');
  if (team) {
    const id = team.dataset.team;
    openTeams.has(id) ? openTeams.delete(id) : openTeams.add(id);
    renderTree();
    return;
  }
  const more = e.target.closest('[data-more]');
  if (more) {
    const id = more.dataset.more;
    openFinished.has(id) ? openFinished.delete(id) : openFinished.add(id);
    renderTree();
    return;
  }
  if (e.target.closest('[data-home]')) { goHome(); return; }
  if (e.target.closest('[data-history]')) { goHistory(); return; }
  if (e.target.closest('[data-memory]')) { goMemory(); return; }
  const n = e.target.closest('.node');
  if (!n) return;
  const next = { sid: n.dataset.sid, aid: n.dataset.aid || null };
  if (sel && sel.sid === next.sid && sel.aid === next.aid) sel = null;   // click again: back to overview
  else { select(next.sid, next.aid); return; }
  detail = null;
  renderTree();
  refreshDetail();
});

function select(sid, aid) {
  reveal(sid);
  sel = { sid, aid: aid || null };
  openPage = '';
  taskOpen = false;
  detail = null;
  detailEl.scrollTop = 0;
  renderTree();
  refreshDetail();
}
treeEl.addEventListener('contextmenu', (e) => {
  const n = e.target.closest('.node[data-sid]');
  if (!n) return;
  e.preventDefault();
  openTerminal(n.dataset.sid);
});

function goHome() {
  sel = null;
  openPage = '';
  detail = null;
  detailEl.scrollTop = 0;
  renderTree();
  renderDetail();
}

function openTerminal(sid) {
  if (api.focusTerminal) api.focusTerminal(sid);
}

// ---------- detail ----------
async function refreshDetail() {
  if (!sel) { detail = null; renderDetail(); return; }
  const want = sel;
  const d = await api.getDetail(want.sid, want.aid);
  if (sel !== want) return;               // selection changed meanwhile
  detail = d;
  renderDetail();
}

function renderDetail() {
  const scroll = detailEl.scrollTop;
  const page = openPage ? ['', '']
    : !sel ? [overviewHtml(), '']
    : detail ? detailHtml(detail)
    : [sessionGone() ? '<p class="ov-sub">This agent is no longer running</p>' : '', ''];
  window.Answer.draw(topEl, page[0]);
  renderGraph();
  renderMemory();
  renderSessions();
  window.Answer.draw(bottomEl, page[1]);
  for (const i of detailEl.querySelectorAll('[data-w]')) i.style.width = i.dataset.w + '%';
  for (const i of detailEl.querySelectorAll('[data-h]')) i.style.height = i.dataset.h + '%';
  detailEl.scrollTop = scroll;
}

// The selected agent with its running subagents, and the other agents working in the same repository. It sits between the two redrawn halves of the
// page and is never replaced, so the 1 s refresh doesn't interrupt hover, focus or movement.
const topEl = document.createElement('div');
const graphSec = document.createElement('section');
const bottomEl = document.createElement('div');
graphSec.className = 'block';
graphSec.hidden = true;
graphSec.innerHTML = '<h2>Working now</h2><p class="ov-sub">No subagents running</p>';
const memSec = document.createElement('section');
memSec.className = 'block memory';
memSec.hidden = true;
const pastSec = document.createElement('section');
pastSec.className = 'past';
pastSec.hidden = true;
detailEl.replaceChildren(topEl, graphSec, memSec, pastSec, bottomEl);
const [graphTitle, noSubs] = graphSec.children;
const orgEl = document.createElement('div');   // the tree of sessions and subagents (org.js)
orgEl.className = 'org';
graphSec.append(orgEl);
orgEl.addEventListener('click', (e) => {
  const more = e.target.closest('[data-done]');
  if (more) { window.Org.toggleDone(more.dataset.done); renderGraph(); return; }
  const open = e.target.closest('[data-open-reply]');
  if (open) {
    window.Org.showReply(open.dataset.openReply);
    renderGraph();
    orgEl.querySelector(`[data-draft="reply:${CSS.escape(open.dataset.openReply)}"]`)?.focus();
    return;
  }
  const card = !e.target.closest('.ans') && e.target.closest('.o-card');
  if (card) select(card.dataset.sid, card.dataset.aid);
});
function renderGraph() {
  const s = sel && detail && state?.sessions.find((x) => x.id === sel.sid);
  graphSec.hidden = !s;
  if (!s) return;
  if (!detail.context) { graphSec.hidden = true; return; }
  // The chart stays up while you look at one of its sessions.
  const lead = state.sessions.find((x) => x.id === s.lead) || s;
  const team = teamOf(lead.id).sort((x, y) => x.startedAt - y.startedAt);   // by start: cards don't jump around
  const any = s.subagents.some((a) => a.running);
  graphTitle.textContent = team.length ? `Organization of ${lead.project.split(/[\\/]/).pop()}` : 'Working now';
  const shown = !!team.length || any || !!sel.aid;
  orgEl.hidden = !shown;
  noSubs.hidden = shown;
  if (shown && window.Answer.draw(orgEl, window.Org.html(lead, team, state, sel))) {
    for (const i of orgEl.querySelectorAll('.bar i[data-w]')) i.style.width = i.dataset.w + '%';
  }
}
// ---------- memory vault ----------
// One graph, used by the Memory page and by the page of a session.
memSec.innerHTML = `<div class="m-head"><h2>Memory</h2><span class="m-sum"></span><button class="btn m-more" type="button">Open memory</button></div>
  <div class="m-pickers"><label>Project <select class="m-project"></select></label><label>Used by <select class="m-session"></select></label></div>
  <div class="m-body"><div class="m-host"></div><aside class="m-note" hidden></aside></div><div class="m-legend"></div>`;
const mem = (c) => memSec.querySelector('.' + c);
const mGraph = window.Memory.create(mem('m-host'), { onPick: pickNote });
let mScope = '', mPicture = '', mData = null, mNote = null, mProject = '', mSession = '', mAt = 0, mBusy = false;
function goMemory(project = '', sid = '') {
  sel = null;
  detail = null;
  openPage = 'memory';
  mProject = project;
  mSession = sid;
  detailEl.scrollTop = 0;
  renderTree();
  renderDetail();
}
function renderMemory() {
  const s = !openPage && sel && !sel.aid && detail && state?.sessions.find((x) => x.id === sel.sid);
  const scope = openPage === 'memory' ? JSON.stringify([mProject, mSession]) : s && !s.remote ? s.id : '';
  if (scope !== mScope) {
    const picture = openPage === 'memory' ? 'page ' + mProject : scope;    // the same notes keep their places when only the session changes
    if (picture !== mPicture) { mGraph.reset(); mData = null; closeNote(); }
    mPicture = picture;
    mScope = scope;
    mAt = 0;
  }
  memSec.classList.toggle('page', openPage === 'memory');
  if (!scope) { memSec.hidden = true; return; }
  if (Date.now() - mAt > 4000 && !mBusy) {
    mBusy = true;
    mAt = Date.now();
    api.getMemory(openPage === 'memory' ? { page: true, project: mProject, sid: mSession } : { sid: s.id })
      .then((d) => { if (mScope === scope) { mData = d; paintMemory(); } }, () => { })
      .finally(() => { mBusy = false; if (mScope !== scope) renderMemory(); });
  }
  paintMemory();
}
function paintMemory() {
  const d = mData;
  memSec.hidden = !d || (openPage !== 'memory' && !d.root);
  if (memSec.hidden) return;
  const sid = openPage === 'memory' ? mSession : sel?.sid;
  const used = d.read || d.changed ? `${d.read} read and ${d.changed} changed by this session` : '';
  const older = d.older ? `${count(d.older)} older ${d.older === 1 ? 'entry' : 'entries'} not shown` : '';
  mem('m-sum').textContent = !d.root ? (d.missing ? `The folder ${d.missing} was not found. Choose another in Settings.` : 'No memory vault was found. Choose its folder in Settings.')
    : (openPage === 'memory' ? [`${plural(d.notes, 'note')} in ${plural(d.projects.length, 'project')}`, sid ? used || 'this session used none' : '', older, d.root]
      : [d.project || 'No project in the vault covers this folder', used || 'this session used no memory', older]).filter(Boolean).join(' · ');
  mem('m-more').hidden = openPage === 'memory';
  mem('m-pickers').hidden = openPage !== 'memory' || !d.root;
  const some = !!d.nodes?.length;
  mem('m-body').hidden = mem('m-legend').hidden = !some;
  if (openPage === 'memory' && d.root) {
    window.UI.setHtml(mem('m-project'), '<option value="">All projects</option>' + d.projects.map((p) => `<option>${esc(p.name)}</option>`).join(''));
    window.UI.setHtml(mem('m-session'), '<option value="">Any session</option>' + d.sessions.map((x) => `<option value="${esc(x.id)}">${esc(x.name)}${x.live ? '' : ' (ended)'}</option>`).join(''));
    mem('m-project').value = mProject;
    mem('m-session').value = mSession;
  }
  if (!some) return;
  mGraph.draw(d, !!used);
  const kinds = Object.keys(window.Memory.KINDS).filter((k) => d.nodes.some((n) => n.kind === k));
  window.UI.setHtml(mem('m-legend'), kinds.map((k) => `<span class="${k}" data-kind="${k}">${window.Memory.KINDS[k]}</span>`).join('') +
    (used ? '<span class="project" data-kind="log">Read by this session</span><span class="project" data-kind="log" data-ring>Changed by it</span>' : ''));
  for (const x of mem('m-legend').querySelectorAll('[data-kind]')) if (!x.querySelector('svg')) {
    const v = window.Memory.svg('svg', { viewBox: '-8 -8 16 16', 'aria-hidden': 'true' });
    window.Memory.shape({ kind: x.dataset.kind }, v, x.dataset.kind === 'project' ? 7 : 5);
    if ('ring' in x.dataset) window.Memory.svg('circle', { class: 'm-ring', r: 8 }, v);
    x.prepend(v);
  }
}
function closeNote() {
  mNote = null;
  mem('m-note').hidden = true;
  mem('m-body').classList.remove('open');
  mGraph.mark(null);
}
async function pickNote(id) {
  if (!id || id === mNote) { closeNote(); return; }
  mNote = id;
  const n = await api.memoryNote(id);
  if (mNote !== id) return;
  if (!n) { closeNote(); return; }
  const used = mData?.nodes.find((x) => x.id === id)?.used;
  const date = /^\d{4}-\d{2}-\d{2}/.exec(n.date)?.[0];
  const about = [window.Memory.KINDS[n.kind], n.kind !== 'project' && n.project, date && dateFmt(dayTs(date), { day: 'numeric', month: 'short', year: 'numeric' }), used && `${used} by this session`];
  mem('m-note').innerHTML = `<h3>${esc(n.title)}</h3><div class="m-kind ${n.kind}">${esc(about.filter(Boolean).join(' · '))}</div>
    <div class="m-text">${window.Memory.noteHtml(n.text) || '<p>This note is empty</p>'}</div>
    <div class="m-acts"><button class="btn" data-open type="button">Open in Obsidian</button>${openPage === 'memory' && n.kind === 'project' && n.project !== mProject ? '<button class="btn" data-enter type="button">Show only this project</button>' : ''}<button class="btn ghost" data-close type="button">Close</button></div>`;
  mem('m-note').dataset.project = n.project;
  mem('m-note').hidden = false;
  mem('m-body').classList.add('open');
  mGraph.mark(id);
}
memSec.addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.classList.contains('m-more')) goMemory(mData?.project || '', sel?.sid || '');
  else if ('open' in b.dataset) api.openMemory(mNote);
  else if ('enter' in b.dataset) { mProject = mem('m-note').dataset.project; renderMemory(); }
  else if ('close' in b.dataset) closeNote();
});
mem('m-project').addEventListener('change', (e) => { mProject = e.target.value; renderMemory(); });
mem('m-session').addEventListener('change', (e) => { mSession = e.target.value; closeNote(); renderMemory(); });
$('vault-browse').addEventListener('click', async () => {
  const folder = await api.browseVault();
  if (folder) api.setSettings({ vaultPath: folder }).then((s) => { fillSettings(s); mAt = 0; });
});

function sessionGone() { return state && sel && !state.sessions.some((s) => s.id === sel.sid); }

function nowBlock(d) {
  const s = d.session;
  if (d.kind === 'subagent') {
    const a = d.subagent;
    const run = a?.waitsFor ? null : d.events.find((e) => e.running);
    if (!a || !a.running) return `<section class="now"><div class="now-label"><span class="dot done"></span>Finished</div>
      <div class="now-time">${a ? ago(a.lastTs, d.now) + ' ago' : ''}</div></section>`;
    return `<section class="now"><div class="now-label"><span class="dot working"></span>Working</div>
      <div class="now-what">${run ? `<span class="tool">${esc(run.name)}</span> <span class="arg">${esc(run.detail)}</span>` : esc(doing(a)[0])}</div>
      ${run ? `<div class="now-time">Running for ${dur(run.durationMs)}</div>` : ''}</section>`;
  }
  const st = s.state;
  const needs = s.needsYou;
  const [tool, ...rest] = (st.detail || '').split(': ');
  const what = st.kind === 'question' && st.approvalId ? ''   // the form below shows the question
    : st.kind === 'asked' ? `<span class="asked">${esc(st.detail)}</span>`
    : st.detail
    ? (rest.length ? `<span class="tool">${esc(tool)}</span> <span class="arg">${esc(rest.join(': '))}</span>` : esc(st.detail))
    : (st.kind === 'idle' ? 'Waiting for your next prompt' : '');
  const form = window.Answer.html(s, state, { alwaysReply: true });
  const approve = form ? `<div class="now-form">${form}</div>`
    : (needs ? `<div class="approve"><button class="btn" data-terminal="${esc(s.id)}" type="button">${s.url ? 'Open in the browser' : 'Open terminal'}</button></div>` : '');
  return `<section class="now">
    <div class="now-label${needs ? ' needs' : ''}"><span class="dot ${dotClass(st.kind)}"></span>${esc(st.label)}${st.from ? ' · ' + esc(st.from) : ''}</div>
    ${what ? `<div class="now-what">${what}</div>` : ''}
    <div class="now-time">For ${ago(s.since, d.now)}</div>
    ${approve}
  </section>`;
}

function detailHtml(d) {
  const s = d.session;
  const a = d.subagent;
  const title = d.kind === 'subagent' ? `${a?.type || 'Subagent'}${a?.description ? ' · ' + a.description : ''}` : s?.name || 'Agent';
  const dot = d.kind === 'subagent' ? (a?.running ? 'working' : 'done') : dotClass(s?.state.kind);
  const meta = [
    s && (d.model || s.model ? esc(model(d.model || s.model)) : esc(s.agent.name)),
    s?.place ? esc(s.place) : '',
    d.kind === 'subagent' ? `in ${esc(s?.name || '')}` : (s?.cwd ? `<span title="${esc(s.cwd)}">${esc(shortPath(s.cwd))}</span>` : ''),
    a?.background ? 'background' : '',
    a?.rounds > 1 ? `round ${a.rounds}` : '',
  ].filter(Boolean).map((x) => `<span>${x}</span>`).join('');
  const actions = d.kind === 'session'
    ? `<div class="d-actions"><button class="btn" data-terminal="${esc(d.sessionId)}" type="button">${s?.url ? 'Open in the browser' : 'Open terminal'}</button></div>`
    : '';
  const head = `<header class="d-head"><div class="d-title"><h1><span class="dot ${dot}"></span><span class="t">${esc(title)}</span></h1>
      <div class="d-meta">${meta}</div></div>${actions}</header>
    ${nowBlock(d)}`;
  if (!d.context && s?.remote) return [head, `<p class="lim-note">This session runs ${s.kind === 'cloud' ? 'in the cloud' : 'on another computer'}. Its title, state and model come from claude.ai. Open it in the browser to see what it is doing or to answer it.</p>`];
  if (!d.context) return [head, s.connected ? activityHtml(d)
    : `<p class="lim-note">Agent Monitor can see that ${esc(s.agent.name)} is running, but not what it is doing. If it can be connected, it is listed in Settings under Other agents.</p>`];
  const lvl = ctxLevel(d.context.pct);
  const t = d.tokens;

  const figures = `<section class="figures">
    <div class="fig"><div class="k">Context</div>
      <div class="v ${lvl === 'low' ? '' : 'num ' + lvl}">${d.context.pct}%</div>
      <div class="bar ${lvl}"><i data-w="${d.context.pct}"></i></div>
      <div class="s">${tokens(d.context.tokens)} of ${tokens(d.context.limit)} tokens</div></div>
    <div class="fig"><div class="k">Tokens</div><div class="v">${tokens(t.total)}</div><div class="s">all input and output</div></div>
    <div class="fig"><div class="k">Output</div><div class="v">${tokens(t.output)}</div><div class="s">written by the model</div></div>
    <div class="fig"><div class="k">${d.kind === 'session' ? 'Subagents' : 'Cache read'}</div>
      <div class="v">${d.kind === 'session' ? (s?.subagents.filter((x) => x.running).length ?? 0) : tokens(t.cacheRead)}</div>
      <div class="s">${d.kind === 'session' ? 'running now' : 'reused context'}</div></div>
  </section>`;

  const task = d.kind === 'subagent' && d.task
    ? `<section class="block"><h2>Task</h2><div class="task${taskOpen ? ' open' : ''}">${esc(d.task)}</div>
        ${d.task.length > 400 ? `<button class="link" data-task type="button">${taskOpen ? 'Show less' : 'Show all'}</button>` : ''}</section>`
    : '';

  return [head, `${figures}
    ${task}
    ${activityHtml(d)}`];
}

function activityHtml(d) {
  const items = d.events.map((e) => {
    if (e.kind === 'tool') {
      const cls = e.running ? 'running' : e.error ? 'error' : '';
      return `<li class="${cls}"><span class="t num">${clock(e.ts)}</span>
        <span class="dot ${e.running ? 'working' : e.error ? 'error' : 'done'}"></span>
        <div class="body"><span class="tool">${esc(e.name)}</span> <span class="arg">${esc(e.detail)}</span></div>
        <span class="dur num">${e.running ? dur(e.durationMs) : e.endTs ? dur(e.durationMs) : ''}</span></li>`;
    }
    const you = e.kind === 'prompt';
    return `<li class="${you ? 'you' : ''}"><span class="t num">${clock(e.ts)}</span><span class="bar-marker"></span>
      <div class="body"><div class="who">${you ? (d.kind === 'subagent' ? 'Task' : 'You') : esc(d.session?.agent.id === 'claude' ? 'Claude' : d.session?.agent.name || 'Agent')}</div><div class="msg">${esc(e.text)}</div></div><span></span></li>`;
  }).join('');

  return `<section class="block"><h2>Activity</h2>${items ? `<ol class="tl">${items}</ol>` : '<p class="ov-sub">Nothing recorded yet</p>'}</section>`;
}

window.Answer.bind(detailEl, () => { if (detail) refreshDetail(); });
detailEl.addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.terminal) openTerminal(b.dataset.terminal);
  else if ('task' in b.dataset) { taskOpen = !taskOpen; renderDetail(); }
});

// ---------- home (nothing selected) ----------
const dateFmt = (ts, opts) => new Date(ts).toLocaleDateString('en-GB', opts);
const dayTs = (key) => new Date(key + 'T12:00:00').getTime();
const count = (n) => Number(n || 0).toLocaleString('en-US');
const plural = (n, word) => `${count(n)} ${word}${n === 1 ? '' : 's'}`;
const fig = (k, v, s) => `<div class="fig"><div class="k">${k}</div><div class="v">${v}</div><div class="s">${s}</div></div>`;

// Usage of all computers and cloud sessions (state.usage, from usage.js), or of this computer alone.
const isCombined = (u) => !!u && u.sources.length > 1;
const sourceName = (x, u) => (x.kind === 'here' ? u.hereLabel : x.kind === 'cloud' ? 'Cloud sessions' : x.name);
function sourceLines(u, pick = (x) => x.today) {
  return u.sources.map((x) => `${sourceName(x, u)} ${tokens(pick(x))}`);
}
function scopeText(u) {
  // Cloud sessions alone don't mean the other computers are counted: say how to add them until one is.
  const others = u ? u.sources.filter((x) => x.kind === 'other').length : 0;
  const hint = !u || others ? '' : u.syncOn ? '. No other computer has written to the shared folder yet'
    : '. To add your other computers, choose a shared folder in Settings';
  if (!isCombined(u)) return 'Token counts are from Claude Code on this computer only' + hint;
  const list = [u.hereLabel.replace(/^This/, 'this'), others ? plural(others, 'other computer') : '', u.sources.some((x) => x.kind === 'cloud') ? 'your cloud sessions' : ''].filter(Boolean);
  return 'Token counts add up Claude Code on ' + list.slice(0, -1).join(', ') + ' and ' + list[list.length - 1] + hint;
}
function sourcesHtml(u) {
  if (!isCombined(u)) return '';
  const rows = u.sources.map((x) => {
    const under = x.kind === 'other' ? (x.updatedAt ? `updated ${ago(x.updatedAt)} ago` : '') : x.kind === 'cloud' ? 'counted on the day each was last active' : 'live';
    return `<li><span class="nm">${esc(sourceName(x, u))}${under ? `<div class="sub">${esc(under)}</div>` : ''}</span><span class="num">${tokens(x.today)}</span><span class="num">${tokens(x.days)}</span></li>`;
  }).join('');
  return `<section class="block"><h2>Where the tokens were used</h2><ul class="list-rows"><li class="hd"><span></span><span>Today</span><span>${u.days.length} days</span></li>${rows}</ul></section>`;
}

function overviewHtml() {
  if (!state) return '';
  const u = state.usage;
  const all = isCombined(u);
  const t = all ? { ...u.today, cacheRead: null } : state.today;
  const burn = state.burn;
  const limitAt = burn?.tokensPerMin && burn.projectedLimitAt
    ? 'limit around ' + new Date(burn.projectedLimitAt).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
    : 'average of the last 15 min';
  return `<h1 class="ov-title">Today</h1>
    <p class="ov-sub">Select an agent to see what it is doing. ${esc(scopeText(u))}</p>
    <section class="figures">
      ${fig('Tokens', tokens(t.total), all ? esc(sourceLines(u).join(' · ')) : `${tokens(t.cacheRead)} of it cache reads`)}
      ${fig('Output', tokens(t.output), 'written by the models')}
      ${fig('Tokens per minute', tokens(burn?.tokensPerMin || 0), all ? 'this computer, ' + limitAt : limitAt)}
      ${fig('Agents', state.counts.sessions, `${state.counts.working} working · ${plural(state.counts.subagents, 'subagent')}`)}
    </section>
    ${chartHtml()}
    ${sourcesHtml(u)}
    ${history?.allTime ? allTimeHtml(history, all ? u.allTime : null) : '<p class="ov-sub">Reading past sessions</p>'}`;
}

function chartHtml() {
  // Live numbers for today; the history scan only runs every 30 s.
  const u = state.usage;
  const all = isCombined(u);
  const days = all ? u.days : (history?.days?.length ? history.days : state.days).map((x) => (x.key === state.today.key ? state.today : x));
  const max = Math.max(1, ...days.map((x) => x.total));
  const n = days.length;
  const step = n > 10 ? 5 : 1;
  const cols = days.map((x, i) => {
    const label = (n - 1 - i) % step === 0 ? dateFmt(dayTs(x.key), { day: 'numeric', month: 'short' }) : '';
    const split = all && x.parts ? '\n' + [[u.hereLabel, x.parts.here], ['Other computers', x.parts.others], ['Cloud sessions', x.parts.cloud]]
      .filter(([, p]) => p.total).map(([n, p]) => `${n} ${tokens(p.total)}`).join(' · ') : '';
    const tip = `${dateFmt(dayTs(x.key), { weekday: 'long', day: 'numeric', month: 'long' })}\n${tokens(x.total)} tokens, ${tokens(x.output)} output${split}`;
    const key = i === n - 1 || x.total === max;   // these keep their number when there is no room for all
    return `<div class="col${i === n - 1 ? ' today' : ''}${key ? ' key' : ''}" title="${esc(tip)}"><div class="plot">${x.total ? `<b>${tokens(x.total)}</b>` : ''}<i data-h="${x.total ? Math.max(1, (x.total / max) * 100).toFixed(1) : 0}"></i></div><span class="lb">${label}</span></div>`;
  }).join('');
  return `<section class="chart"><div class="chart-head"><h2>Tokens per day, last ${n} days</h2><span class="num">peak ${tokens(max)}</span></div>
    <div class="cols${n > 10 ? ' many' : ''}">${cols}</div></section>`;
}

// One column per month from the first one with tokens to the current one. days: { 'YYYY-MM-DD': tokens }.
function monthsHtml(days) {
  const sums = new Map();
  for (const [key, t] of Object.entries(days || {})) sums.set(key.slice(0, 7), (sums.get(key.slice(0, 7)) || 0) + t);
  if (!sums.size) return '';
  const now = state.today.key.slice(0, 7);
  const months = [];
  for (let m = [...sums.keys()].sort()[0]; m <= now;) {
    months.push({ key: m, total: sums.get(m) || 0 });
    const [y, n] = m.split('-').map(Number);
    m = n === 12 ? `${y + 1}-01` : `${y}-${String(n + 1).padStart(2, '0')}`;
  }
  const max = Math.max(1, ...months.map((x) => x.total));
  const n = months.length, step = Math.ceil(n / 8);
  const cols = months.map((x, i) => {
    const ts = dayTs(x.key + '-15');
    const label = (n - 1 - i) % step === 0 ? `${dateFmt(ts, { month: 'short' })}<br>${dateFmt(ts, { year: 'numeric' })}` : '';
    const key = i === n - 1 || x.total === max;
    return `<div class="col${i === n - 1 ? ' today' : ''}${key ? ' key' : ''}" title="${esc(`${dateFmt(ts, { month: 'long', year: 'numeric' })}\n${tokens(x.total)} tokens`)}"><div class="plot">${x.total ? `<b>${tokens(x.total)}</b>` : ''}<i data-h="${x.total ? Math.max(1, (x.total / max) * 100).toFixed(1) : 0}"></i></div><span class="lb">${label}</span></div>`;
  }).join('');
  return `<section class="chart"><div class="chart-head"><h2>Tokens per month, all time</h2><span class="num">peak ${tokens(max)}</span></div>
    <div class="cols months${n > 10 ? ' many' : ''}">${cols}</div></section>`;
}

// combined: usage.js's all-time figures of every computer and the cloud. Projects, sessions and tools stay
// this computer's: the shared folder only gets numbers, never folder names or titles.
function allTimeHtml(h, combined) {
  const a = combined || h.allTime;
  const w = combined ? combined.waits : h.waits;
  const here = combined ? ' on this computer' : '';
  const sub = [
    a.since ? `Since ${dateFmt(a.since, { day: 'numeric', month: 'long', year: 'numeric' })}` : '',
    plural(a.activeDays, 'active day'),
    a.busiestDay ? `busiest ${dateFmt(dayTs(a.busiestDay.key), { day: 'numeric', month: 'long' })} with ${tokens(a.busiestDay.total)}` : '',
  ].filter(Boolean).join(' · ');
  const row = (name, under, v1, v2, tip = '') => `<li${tip ? ` title="${esc(tip)}"` : ''}><span class="nm">${esc(name)}${under ? `<div class="sub">${esc(under)}</div>` : ''}</span><span class="num">${v1}</span><span class="num">${v2}</span></li>`;
  const list = (title, c1, c2, rows) => `<section class="block"><h2>${title}</h2><ul class="list-rows"><li class="hd"><span></span><span>${c1}</span><span>${c2}</span></li>${rows.join('')}</ul></section>`;
  const share = (x) => { const p = (x / Math.max(1, a.total)) * 100; return p > 0 && p < 1 ? '<1%' : Math.round(p) + '%'; };

  return `<h1 class="ov-title">All time</h1>
    <p class="ov-sub" title="${combined ? 'Counted from the Claude Code transcripts of all your computers that share a folder, and your cloud sessions' : 'Counted from the Claude Code transcripts on this computer'}. Other agents are not included">${esc(sub)}</p>
    <section class="figures">
      ${fig('Tokens', tokens(a.total), `${tokens(a.input)} input · ${tokens(a.output)} output · ${tokens(a.cacheRead)} cache reads`)}
      ${fig('Sessions', count(a.sessions), `${plural(a.prompts, 'prompt')} · ${plural(a.subagents, 'subagent')}`)}
      ${fig('Tool calls', count(a.toolCalls), `${count(a.toolErrors)} failed`)}
      ${fig('Waited on you', w.totalWaitMs ? dur(w.totalWaitMs) : '0s', w.count ? `${plural(w.count, 'time')} · longest ${dur(w.longestWaitMs)}` : 'approvals and questions')}
    </section>
    ${monthsHtml(combined ? combined.dayTotals : h.dayTotals)}
    <div class="split">
      ${list('Projects' + here, 'Tokens', 'Output', h.projects.slice().sort((x, y) => y.tokens.total - x.tokens.total).slice(0, 8)
        .map((p) => row(shortPath(p.project), `${plural(p.sessions, 'session')} · active ${ago(p.lastActive)} ago`, tokens(p.tokens.total), tokens(p.tokens.output), p.project)))}
      ${list('Models', 'Tokens', 'Share', a.models.map((m) => row(model(m.model), '', tokens(m.total), share(m.total), m.model)))}
      ${list('Recent sessions' + here, 'Tokens', 'Tools', h.sessions.slice(0, 8)
        .map((x) => row(x.title, `${shortPath(x.project)} · ${ago(x.end)} ago`, tokens(x.tokens.total), count(x.toolCalls), x.title)))}
      ${list('Tools' + here, 'Calls', 'Failed', h.tools.slice(0, 8).map((x) => row(x.name, '', count(x.calls), count(x.errors))))}
    </div>`;
}

// ---------- history: every session that has ended (running ones are in the sidebar) ----------
const PAST_STEP = 100;
pastSec.innerHTML = `<h1 class="ov-title">History</h1><p class="ov-sub" id="past-sum"></p>
  <div class="m-pickers"><input id="past-search" type="search" placeholder="Search by title or folder" aria-label="Search sessions" spellcheck="false">
  <label>Project <select id="past-project"></select></label></div><div id="past-list"></div>`;
let pastLimit = PAST_STEP;
function goHistory() {
  sel = null;
  detail = null;
  openPage = 'history';
  pastLimit = PAST_STEP;
  detailEl.scrollTop = 0;
  renderTree();
  renderDetail();
  setTimeout(renderSessions);   // setHtml holds back until the click is over
}
function renderSessions() {
  pastSec.hidden = openPage !== 'history';
  if (pastSec.hidden) return;
  const live = new Set(state?.sessions.map((x) => x.id));
  const all = history?.sessions.filter((x) => !live.has(x.sessionId));
  const project = $('past-project');
  const chosen = project.value;
  const names = [...new Set((all || []).map((x) => x.project).filter(Boolean))].sort((a, b) => shortPath(a).localeCompare(shortPath(b)));
  if (window.UI.setHtml(project, '<option value="">All projects</option>' + names.map((p) => `<option value="${esc(p)}" title="${esc(p)}">${esc(shortPath(p))}</option>`).join(''))) {
    project.value = names.includes(chosen) ? chosen : '';
  }
  const words = $('past-search').value.toLowerCase().split(/\s+/).filter(Boolean);
  const found = (all || []).filter((x) => {
    if (project.value && x.project !== project.value) return false;
    const text = `${x.title} ${x.project || ''} ${x.sessionId}`.toLowerCase();
    return words.every((w) => text.includes(w));
  });
  const filtered = words.length || project.value;
  $('past-sum').textContent = !all ? 'Reading past sessions'
    : `${filtered ? `${count(found.length)} of ` : ''}${plural(all.length, 'past session')} · Claude Code on this computer, newest first`;
  window.UI.setHtml($('past-list'), !all ? '' : !found.length
    ? `<p class="ov-sub">${filtered ? 'No session matches' : 'No past sessions yet'}</p>`
    : pastHtml(found.slice(0, pastLimit)) + (found.length > pastLimit ? `<button class="btn" data-past-more type="button">Show ${count(Math.min(PAST_STEP, found.length - pastLimit))} more</button>` : ''));
}
// Made once: creating them for every row makes the list slow to build.
const [pastTime, pastDate, pastDay] = [{ hour: '2-digit', minute: '2-digit' }, { day: 'numeric', month: 'short', year: 'numeric' },
  { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }].map((o) => new Intl.DateTimeFormat('en-GB', o));
// Grouped by the day a session was last active. Only fixed times, so the list is not redrawn every second.
function pastHtml(list) {
  const full = (ts) => `${pastDate.format(ts)}, ${pastTime.format(ts)}`;
  const days = new Map();
  for (const x of list) {
    const day = pastDay.format(x.end);
    if (!days.has(day)) days.set(day, []);
    days.get(day).push(x);
  }
  const row = (x) => {
    const tip = [x.title, x.project, `Started ${full(x.start)}`, `Last active ${full(x.end)}`].filter(Boolean).join('\n');
    const under = [x.project && shortPath(x.project), model(x.model)].filter(Boolean).join(' · ');
    return `<li title="${esc(tip)}"><span class="num when">${pastTime.format(x.end)}</span>
      <span class="nm">${esc(x.title)}<div class="sub">${esc(under)}</div></span>
      <span class="num">${tokens(x.tokens.total)}</span><span class="num">${count(x.toolCalls)}</span><span class="num">${count(x.subagents)}</span></li>`;
  };
  return [...days].map(([day, xs]) => `<section class="block"><ul class="list-rows"><li class="hd"><h2>${esc(day)}</h2><span>Tokens</span><span>Tools</span><span>Subagents</span></li>${xs.map(row).join('')}</ul></section>`).join('');
}
const refilter = () => { pastLimit = PAST_STEP; renderSessions(); };
$('past-search').addEventListener('input', refilter);
$('past-search').addEventListener('keydown', (e) => { if (e.key === 'Escape' && e.target.value) e.stopPropagation(); });   // clears the field first
$('past-project').addEventListener('change', refilter);
pastSec.addEventListener('click', (e) => {
  if (e.target.closest('[data-past-more]')) { pastLimit += PAST_STEP; setTimeout(renderSessions); }
});

// ---------- focus from the floating window ----------
function focusSession(id) {
  openPage = '';
  sel = { sid: id, aid: null };
  detail = null;
  reveal(id);
  flashId = id;
  flashUntil = Date.now() + 1600;
  if (state) renderTree();
  treeEl.querySelector(`.node.s[data-sid="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  refreshDetail();
}

// ---------- settings ----------
function fillSettings(s) {
  if (!s) return;
  window.Accent.apply(s.accent);
  fillAccent(s.accent);
  $('island-row').hidden = !s.hasNotch;
  for (const el of form.elements) {
    if (!el.name || !(el.name in s) || el === document.activeElement) continue;
    if (el.type === 'checkbox') el.checked = !!s[el.name];
    else el.value = String(s[el.name]);
  }
}
// Accent color: a named one, or any color from the picker.
const accentEl = $('accent'), picker = $('accent-pick');
accentEl.insertAdjacentHTML('afterbegin', Object.entries(window.Accent.NAMED).map(([id, c]) =>
  `<label title="${c.name}"><input type="radio" name="accentChoice" value="${id}" aria-label="${c.name}"><span class="sw" data-c="${c.hex}"></span></label>`).join(''));
for (const x of accentEl.querySelectorAll('[data-c]')) x.style.background = x.dataset.c;
function fillAccent(value) {
  const named = value in window.Accent.NAMED, own = !named && window.Accent.valid(value);
  if (own && document.activeElement !== picker) picker.value = value;
  for (const r of accentEl.querySelectorAll('[type=radio]')) r.checked = own ? r.value === 'custom' : r.value === (named ? value : 'orange');
  $('accent-own').style.background = picker.value;
}
const setAccent = (accent) => api.setSettings({ accent }).then(fillSettings);
accentEl.addEventListener('change', (e) => {
  if (e.target.type === 'radio' && e.target.value !== 'custom') setAccent(e.target.value);
});
// Choosing Custom opens the picker. The app follows while a color is picked, and it is saved once the picker closes.
$('accent-custom').addEventListener('click', () => { setAccent(picker.value); picker.showPicker(); });
picker.addEventListener('input', () => { window.Accent.apply(picker.value); $('accent-own').style.background = picker.value; });
picker.addEventListener('change', () => setAccent(picker.value));

form.addEventListener('change', (e) => {
  const el = e.target;
  if (accentEl.contains(el)) return;
  if (!el.name) return;
  let v;
  if (el.type === 'checkbox') v = el.checked;
  else if (el.type === 'number' || el.name === 'contextLimit') { v = Number(el.value); if (!Number.isFinite(v)) return; }
  else v = el.value.trim();
  api.setSettings({ [el.name]: v }).then(fillSettings);
});
form.addEventListener('submit', (e) => e.preventDefault());
$('usage-browse').addEventListener('click', () => api.browseUsageFolder().then(fillSettings));
$('btn-settings').addEventListener('click', () => { drawer.hidden = !drawer.hidden; });
$('btn-close').addEventListener('click', () => { drawer.hidden = true; });
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (!drawer.hidden) drawer.hidden = true;
  else if (mNote) closeNote();
  else if (sel || openPage) goHome();
});

// ---------- wiring ----------
function onState(next) {
  if (!next) return;
  state = next;
  renderTop();
  renderTree();
  if (sel) refreshDetail(); else renderDetail();
}
api.onState(onState);
api.onSettings(fillSettings);
api.onFocusSession(focusSession);
if (api.onHistory) api.onHistory((h) => { history = h; if (!sel) renderDetail(); });
api.getState().then(onState);
// Windows Terminal's own default profile decides there, so the choice is only offered elsewhere.
api.listTerminals().then((list) => {
  for (const t of list) form.elements.terminal.append(new Option(t.name, t.id));
  $('terminal-row').hidden = !list.length;
  return api.getSettings();
}).then(fillSettings);
if (api.getHistory) api.getHistory().then((h) => { history = h; if (!sel) renderDetail(); });
