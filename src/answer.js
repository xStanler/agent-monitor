'use strict';
// Answering an agent from the app, shared by the floating window and the main one:
// permission prompts (Allow / Deny), Claude's questions (options or your own words), and a
// free reply typed into an idle session's terminal.
(() => {
  const { esc, setHtml } = window.UI;
  const api = window.dock;
  const drafts = new Map();   // input key -> text, kept across redraws
  const picks = new Map();    // `${requestId}:${questionIndex}` -> Set of option labels
  const notes = new Map();    // request or session id -> message shown under the form
  const busy = new Set();
  let redraw = () => {};

  const input = (key, placeholder) =>
    `<input class="ans-in" type="text" data-draft="${esc(key)}" placeholder="${esc(placeholder)}" aria-label="${esc(placeholder)}" maxlength="4000" autocomplete="off" spellcheck="false">`;
  const note = (id, extra = '') => {
    const t = notes.get(id) || extra;
    return t ? `<div class="ans-note${notes.has(id) ? ' bad' : ''}">${esc(t)}</div>` : '';
  };
  const left = (req) => {
    if (!req.expiresAt) return '';
    const s = Math.max(0, Math.round((req.expiresAt - Date.now()) / 1000));
    return `Back to the terminal in ${s}s`;
  };

  function permissionHtml(req) {
    return `<div class="ans">
      ${req.full ? `<pre class="ans-full">${esc(req.full)}</pre>` : ''}
      <div class="ans-row">
        <button class="ans-b primary" data-decide="allow" data-id="${esc(req.id)}" type="button">Allow</button>
        <button class="ans-b" data-decide="deny" data-id="${esc(req.id)}" type="button">Deny</button>
        <button class="ans-b ghost" data-decide="terminal" data-id="${esc(req.id)}" type="button">Terminal</button>
      </div>${note(req.id, left(req))}</div>`;
  }

  const instant = (req) => req.questions.length === 1 && !req.questions[0].multiSelect;

  function questionHtml(req) {
    const blocks = req.questions.map((q, i) => {
      const key = `${req.id}:${i}`;
      const chosen = picks.get(key) || new Set();
      const opts = (q.options || []).map((o, oi) =>
        `<button class="ans-opt${chosen.has(o.label) ? ' on' : ''}" data-pick="${i}" data-opt="${oi}" data-id="${esc(req.id)}" aria-pressed="${chosen.has(o.label)}" type="button" title="${esc(o.description || '')}">${esc(o.label)}</button>`).join('');
      return `<div class="ans-q"><div class="ans-text">${esc(q.question)}</div>
        <div class="ans-opts">${opts}</div>${input(key, 'Or write your own answer')}</div>`;
    }).join('');
    return `<div class="ans" data-form="${esc(req.id)}">${blocks}
      <div class="ans-row">
        <button class="ans-b primary" data-submit="${esc(req.id)}" type="button">Send</button>
        <button class="ans-b ghost" data-decide="terminal" data-id="${esc(req.id)}" type="button">Terminal</button>
      </div>${note(req.id, left(req))}</div>`;
  }

  // Reply to a session that finished its turn. `asked`: it ended with a question.
  function replyHtml(s, showAsk) {
    const sending = busy.has(s.id);
    return `<div class="ans">
      ${showAsk && s.state.kind === 'asked' ? `<div class="ans-text">${esc(s.state.detail)}</div>` : ''}
      ${input('reply:' + s.id, 'Write a reply')}
      <div class="ans-row">
        <button class="ans-b primary" data-reply="${esc(s.id)}" type="button"${sending ? ' disabled' : ''}>${sending ? 'Sending' : 'Send'}</button>
        ${s.state.kind === 'asked' ? `<button class="ans-b ghost" data-dismiss="${esc(s.id)}" type="button">Not now</button>` : ''}
      </div>${note(s.id)}</div>`;
  }

  // What to show for a session, or '' when it needs nothing that can be answered here.
  function html(s, state, { alwaysReply = false, showAsk = false } = {}) {
    const req = (state.approvals || []).find((r) => r.id === s.state.approvalId);
    if (req) { known.set(req.id, req); return req.questions ? questionHtml(req) : permissionHtml(req); }
    if (s.canReply && (alwaysReply || s.state.kind === 'asked')) return replyHtml(s, showAsk);
    return '';
  }
  const known = new Map();

  async function submit(id) {
    const req = known.get(id);
    if (!req) return;
    const answers = {};
    for (let i = 0; i < req.questions.length; i++) {
      const q = req.questions[i], key = `${id}:${i}`;
      const own = (drafts.get(key) || '').trim();
      const chosen = [...(picks.get(key) || [])];
      const parts = q.multiSelect ? [...chosen, ...(own ? [own] : [])] : [own || chosen[0]].filter(Boolean);
      if (!parts.length) { notes.set(id, req.questions.length > 1 ? 'Answer every question first' : 'Pick an option or write an answer'); redraw(); return; }
      answers[q.question] = parts.join(', ');
    }
    notes.delete(id);
    const ok = await api.decide(id, 'answer', answers);
    if (!ok) notes.set(id, 'This question is no longer waiting here');
    for (let i = 0; i < req.questions.length; i++) { picks.delete(`${id}:${i}`); drafts.delete(`${id}:${i}`); }
    api.doneTyping();
    redraw();
  }

  async function reply(sid) {
    const key = 'reply:' + sid;
    const text = (drafts.get(key) || '').trim();
    if (!text || busy.has(sid)) return;
    busy.add(sid); notes.delete(sid); redraw();
    let r;
    try { r = await api.reply(sid, text); } catch { r = { ok: false, message: 'Could not send the reply' }; }
    busy.delete(sid);
    if (r.ok) { drafts.delete(key); api.doneTyping(); } else notes.set(sid, r.message || 'Could not send the reply');
    redraw();
  }

  function bind(root, onRedraw) {
    redraw = onRedraw;
    root.addEventListener('pointerdown', (e) => { if (e.target.closest('[data-draft]')) api.startTyping(); });
    root.addEventListener('input', (e) => { const k = e.target.dataset?.draft; if (k) drafts.set(k, e.target.value); });
    root.addEventListener('keydown', (e) => {
      const k = e.target.dataset?.draft;
      if (!k || e.isComposing) return;
      if (e.key === 'Enter') { e.preventDefault(); k.startsWith('reply:') ? reply(k.slice(6)) : submit(k.slice(0, k.lastIndexOf(':'))); }
      else if (e.key === 'Escape') { e.stopPropagation(); e.target.blur(); api.doneTyping(); }
    });
    root.addEventListener('click', (e) => {
      if (!e.target.closest('.ans')) return;
      e.stopImmediatePropagation();          // clicks in the form don't also open the agent
      const b = e.target.closest('button');
      if (!b) return;
      const d = b.dataset;
      if (d.decide) api.decide(d.id, d.decide);
      else if (d.submit) submit(d.submit);
      else if (d.reply) reply(d.reply);
      else if (d.dismiss) api.dismissAsk(d.dismiss);
      else if (d.pick) {
        const req = known.get(d.id), q = req.questions[d.pick], label = q.options[d.opt].label, key = `${d.id}:${d.pick}`;
        const set = picks.get(key) || new Set();
        if (q.multiSelect) set.has(label) ? set.delete(label) : set.add(label);
        else { set.clear(); set.add(label); drafts.delete(key); }
        picks.set(key, set);
        if (instant(req)) submit(d.id); else redraw();
      }
    });
  }

  // Redraws `el`, keeping what is being typed, the focus and the cursor.
  function draw(el, markup) {
    const a = document.activeElement;
    const key = el.contains(a) ? a.dataset?.draft : null;
    const range = key ? [a.selectionStart, a.selectionEnd] : null;
    const changed = setHtml(el, markup);
    for (const i of el.querySelectorAll('[data-draft]')) {
      const v = drafts.get(i.dataset.draft) || '';
      if (i.value !== v) i.value = v;
      if (changed && i.dataset.draft === key) { i.focus({ preventScroll: true }); i.setSelectionRange(...range); }
    }
    return changed;
  }

  window.Answer = { html, bind, draw };
})();
