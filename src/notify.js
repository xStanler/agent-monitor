'use strict';
// Windows notifications driven by consecutive Collector snapshots.
//
// Usage (main process):
//   const { createNotifier } = require('./notify');
//   const notifier = createNotifier({ Notification, getSettings: () => settings, onClick: (id) => showMain(id) });
//   ... after every collector tick: notifier.update(lastState);
//
// Settings keys (defaults used when missing):
//   notifyNeedsYou true, notifyDone true, notifyContext true, notifySound true, notifyMinWorkSec 60

const DEFAULTS = {
  notifyNeedsYou: true,
  notifyDone: true,
  notifyContext: true,
  notifySound: true,
  notifyMinWorkSec: 60,
};
const DEBOUNCE_MS = 30000;
const CONTEXT_WARN_PCT = 85;
const NEEDS_KINDS = new Set(['permission', 'question', 'input', 'asked']);

function fmtDuration(ms) {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h ${m % 60} min`;
}

function needsTitle(s) {
  switch (s.state.kind) {
    case 'permission': return s.state.label === 'Plan ready for review' ? `${s.name}: plan ready for review` : `${s.name} needs permission`;
    case 'question': return `${s.name} has a question`;
    case 'asked': return `${s.name} asked you something`;
    default: return `${s.name} is waiting for you`;
  }
}

function createNotifier({ Notification, getSettings, onClick, onShown }) {
  let prev = null;                 // Map sessionId -> { kind, pct }
  const workingSince = new Map();  // sessionId -> ts when the current stretch of work began
  const contextWarned = new Set(); // sessionIds already warned about context
  const lastSent = new Map();      // `${id}:${kind}` -> ts
  const live = new Set();          // keep Notification objects referenced so click handlers survive GC

  const cfg = () => ({ ...DEFAULTS, ...(getSettings ? getSettings() || {} : {}) });

  function send(sessionId, kind, title, body) {
    const key = `${sessionId}:${kind}`;
    const now = Date.now();
    if (now - (lastSent.get(key) || 0) < DEBOUNCE_MS) return;
    lastSent.set(key, now);
    if (!Notification || (Notification.isSupported && !Notification.isSupported())) return;
    const n = new Notification({ title, body: body || '', silent: !cfg().notifySound });
    live.add(n);
    const drop = () => live.delete(n);
    n.on('click', () => { drop(); if (onClick) onClick(sessionId); });
    n.on('close', drop);
    n.on('failed', drop);
    if (onShown) n.on('show', onShown);
    n.show();
    const t = setTimeout(drop, 10 * 60 * 1000);
    if (t.unref) t.unref();
  }

  function update(state) {
    if (!state || !Array.isArray(state.sessions)) return;
    const now = state.now || Date.now();
    const c = cfg();
    const next = new Map();

    for (const s of state.sessions) {
      const kind = s.state?.kind || 'idle';
      const pct = s.context?.pct || 0;
      const approvalId = s.state?.approvalId || null;
      next.set(s.id, { kind, pct, approvalId });

      // Track how long the session has been busy (needs-you pauses don't reset it; idle does).
      if (kind === 'idle') {
        // handled below via transition
      } else if (!workingSince.has(s.id)) {
        workingSince.set(s.id, prev ? (s.since || now) : (s.since || now));
      }

      if (!prev) continue; // startup snapshot: establish baseline only
      const p = prev.get(s.id);
      const pkind = p ? p.kind : null;

      // Each new prompt waiting in the app counts, even right after another one.
      const newPrompt = approvalId && approvalId !== p?.approvalId;
      if (c.notifyNeedsYou && NEEDS_KINDS.has(kind) && (!NEEDS_KINDS.has(pkind) || newPrompt)) {
        const from = s.state.from ? ` (${s.state.from})` : '';
        send(s.id, approvalId ? `needs:${approvalId}` : 'needs', needsTitle(s), (s.state.detail || '') + from);
      }

      if (kind === 'idle' && pkind && pkind !== 'idle' && pkind !== 'asked') {
        const started = workingSince.get(s.id);
        const dur = started ? now - started : 0;
        if (c.notifyDone && dur >= c.notifyMinWorkSec * 1000) {
          send(s.id, 'done', `${s.name} finished`, `Worked for ${fmtDuration(dur)}`);
        }
      }

      if (c.notifyContext && pct >= CONTEXT_WARN_PCT && (!p || p.pct < CONTEXT_WARN_PCT) && !contextWarned.has(s.id)) {
        contextWarned.add(s.id);
        send(s.id, 'context', `${s.name}: context ${pct}% full`,
          'It will compact soon. Consider /compact or starting a fresh session.');
      }
    }

    // On the startup snapshot, sessions already past the threshold shouldn't warn later.
    if (!prev) for (const s of state.sessions) if ((s.context?.pct || 0) >= CONTEXT_WARN_PCT) contextWarned.add(s.id);

    for (const s of state.sessions) if (['idle', 'asked'].includes(s.state?.kind || 'idle')) workingSince.delete(s.id);
    for (const id of [...workingSince.keys()]) if (!next.has(id)) workingSince.delete(id);
    for (const id of [...contextWarned]) if (!next.has(id)) contextWarned.delete(id);
    prev = next;
  }

  return { update };
}

module.exports = { createNotifier, NOTIFY_DEFAULTS: DEFAULTS };
