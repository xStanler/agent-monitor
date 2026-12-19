'use strict';
// What connected agents other than Claude Code report about themselves (see hooks/agent-hook.js and
// hooks/opencode-plugin.mjs), and which running program each report belongs to.
const { summarize, clip } = require('./approvals');
const { closingQuestion } = require('./closing-question');

const MAX_LOG = 60;
const MAX_TRIES = 3;
const KEEP_MS = 24 * 3600 * 1000;

function toolInfo(tool, input) {
  let args = input;
  if (typeof args === 'string') { try { args = JSON.parse(args); } catch { args = { input } ; } }
  return { name: String(tool || 'Tool'), detail: summarize(tool, args) };
}

/** One report in common terms: { type, session, cwd, ... } or null when it changes nothing. */
function normalize(agent, event, p = {}) {
  const at = { session: p.session_id || p.sessionId || p.conversationId || p.sessionID || '', cwd: p.cwd || p.workspacePaths?.[0] || '', model: p.model || p.modelName || null };
  const tool = () => ({ id: p.tool_use_id || p.toolCall?.id || p.id || null, ...toolInfo(p.tool_name || p.toolName || p.toolCall?.name || p.tool, p.tool_input ?? p.toolArgs ?? p.toolCall?.args ?? p.input) });
  const out = (type, more) => ({ type, ...at, ...more });
  if (agent === 'opencode') {
    if (event === 'tool' || event === 'tool-done') return out(event, { ...tool(), child: p.child, error: !!p.error });
    if (event === 'sub-start') return out('sub-start', { sub: p.child, subType: 'subagent', description: p.description || '' });
    if (p.child) return event === 'idle' || event === 'end' ? out('sub-stop', { sub: p.child }) : null;
    return out(event, { text: p.text, prompt: p.prompt });
  }
  if (agent === 'antigravity' && p.rootConversationId && p.rootConversationId !== p.conversationId) return null;   // a subagent's own loop
  const child = p.agent_id || undefined;
  switch (event) {
    case 'SessionStart': case 'sessionStart': return out('start');
    case 'SessionEnd': case 'sessionEnd': return out('end');
    case 'UserPromptSubmit': case 'BeforeAgent': case 'userPromptSubmitted': return child ? null : out('prompt', { prompt: p.prompt });
    case 'PreInvocation': return out('prompt', { prompt: p.lastUserInput });
    case 'PreToolUse': case 'BeforeTool': return out('tool', { ...tool(), child });
    case 'PostToolUse': case 'AfterTool': case 'postToolUse': return out('tool-done', { ...tool(), child, error: !!p.error });
    case 'Stop': case 'AfterAgent': case 'agentStop': return child || p.fullyIdle === false ? null : out('idle', { text: p.last_assistant_message || p.prompt_response || '' });
    case 'Interrupt': return out('idle');
    case 'SubagentStart': return out('sub-start', { sub: p.agent_id, subType: p.agent_type, description: '' });
    case 'SubagentStop': return out('sub-stop', { sub: p.agent_id });
    case 'subagentStart': return out('sub-start', { sub: p.agentName, subType: p.agentDisplayName || p.agentName, description: p.agentDescription || '' });
    case 'subagentStop': return out('sub-stop', { sub: p.agentName });
    case 'PermissionRequest': return out('asks', { ...tool() });
    case 'Notification': return p.notification_type === 'ToolPermission' ? out('asks', { name: '', detail: clip(p.details?.command || p.details?.title || p.message) }) : null;
    case 'notification':
      return p.notification_type === 'permission_prompt' ? out('asks', { name: '', detail: clip(p.message) })
        : p.notification_type === 'elicitation_dialog' ? out('asks', { name: '', detail: clip(p.message), question: true }) : null;
    default: return null;
  }
}

/** `owner(pid)`: the running agent a program belongs to, or 0. `refresh()`: look at the running programs now. */
function createStatus({ owner, refresh, onChange = () => {} }) {
  const sessions = new Map();   // "agent:session" -> what it last reported

  function get(agent, n) {
    const key = `${agent}:${n.session}`;
    let s = sessions.get(key);
    if (!s) {
      s = { key, agent, session: n.session, cwd: '', model: null, status: 'idle', since: Date.now(), at: 0, seen: 0, ask: '', asks: null, subs: new Map(), log: [], pid: 0, tries: 0 };
      sessions.set(key, s);
      for (const [k, x] of sessions) if (Date.now() - x.seen > KEEP_MS && x !== s) sessions.delete(k);
    }
    return s;
  }

  async function link(s, pid) {
    if (s.pid || s.tries >= MAX_TRIES) return;
    s.pid = owner(pid);
    if (s.pid) return;
    s.tries++;
    await refresh();
    s.pid = s.pid || owner(pid);
  }

  const push = (s, e) => { s.log.push(e); if (s.log.length > MAX_LOG) s.log.shift(); };
  function setStatus(s, status, at) { if (s.status !== status) { s.status = status; s.since = at; } }
  const closeTools = (s, at) => { for (const e of s.log) if (e.kind === 'tool' && !e.endTs) e.endTs = at; };

  /** Takes one report in. Resolves once it is known which program it came from. */
  async function report({ agent, event, at, pid, payload }) {
    const n = normalize(agent, event, payload);
    if (!n || !n.session) return;
    if (n.type === 'end') { if (sessions.delete(`${agent}:${n.session}`)) onChange(); return; }
    const s = get(agent, n);
    const when = Math.min(Number(at) || Date.now(), Date.now());
    const late = when < s.at;                 // tool reports may overtake each other
    s.at = Math.max(s.at, when); s.seen = Date.now();
    if (n.cwd && !n.child) s.cwd = n.cwd;
    if (n.model) s.model = n.model;
    const sub = n.child && s.subs.get(n.child);
    switch (n.type) {
      case 'prompt':
        // Antigravity repeats the prompt before every model call.
        if (n.prompt && s.lastPrompt !== n.prompt) push(s, { kind: 'prompt', ts: when, text: clip(n.prompt, 600) });
        s.lastPrompt = n.prompt;
        s.ask = ''; s.asks = null; setStatus(s, 'working', when); break;
      case 'working': if (!late) { s.ask = ''; setStatus(s, 'working', when); } break;
      case 'tool':
        if (late && s.status === 'idle') break;
        if (sub) { sub.activity = { name: n.name, detail: n.detail }; break; }
        if (n.id && s.log.some((e) => e.id === n.id)) break;
        if (!late) { s.asks = null; s.ask = ''; setStatus(s, 'working', when); }
        push(s, { kind: 'tool', id: n.id, ts: when, name: n.name, detail: n.detail }); break;
      case 'tool-done': {
        if (sub) { sub.activity = null; break; }
        if (!late) s.asks = null;
        const e = s.log.findLast((x) => x.kind === 'tool' && !x.endTs && (n.id ? x.id === n.id : x.name === n.name));
        if (e) { e.endTs = when; e.error = n.error; }
        else if (!n.id || !s.log.some((x) => x.id === n.id)) push(s, { kind: 'tool', id: n.id, ts: when, endTs: when, name: n.name, detail: n.detail, error: n.error });
        break;
      }
      case 'asks': setStatus(s, 'working', when); s.asks = { text: [n.name, n.detail].filter(Boolean).join(': '), question: !!n.question }; break;
      case 'sub-start': if (n.sub) s.subs.set(n.sub, { id: String(n.sub), type: n.subType || 'subagent', description: n.description || '', running: true, startedAt: when, activity: null }); break;
      case 'sub-stop': s.subs.delete(n.sub); break;
      case 'idle':
        closeTools(s, when); s.asks = null; s.subs.clear(); setStatus(s, 'idle', when);
        if (n.text) push(s, { kind: 'text', ts: when, text: clip(n.text, 600) });
        s.ask = closingQuestion(n.text || ''); break;
    }
    onChange();
    await link(s, pid);
    if (s.pid) onChange();
  }

  const newest = (pid) => [...sessions.values()].filter((s) => s.pid === pid).sort((a, b) => b.seen - a.seen)[0];

  /** A session from the process list with what the agent reported added to it. */
  function merge(base) {
    const s = newest(base.pid);
    if (!s || s.agent !== base.agent.id) return base;
    const tool = s.log.findLast((e) => e.kind === 'tool' && !e.endTs);
    const state = s.asks ? { kind: s.asks.question ? 'question' : 'permission', label: s.asks.question ? 'Has a question' : 'Needs permission', detail: s.asks.text, from: null }
      : s.status === 'idle' ? { kind: 'idle', label: 'Idle', detail: '', from: null }
      : { kind: 'working', label: 'Working', detail: tool ? `${tool.name}${tool.detail ? ': ' + tool.detail : ''}` : '', from: null };
    const cwd = s.cwd || base.cwd;
    return { ...base, cwd, name: cwd ? cwd.split(/[\\/]/).filter(Boolean).pop() || cwd : base.name, model: s.model, status: s.status === 'idle' ? 'idle' : 'busy',
      since: s.since, lastTs: s.seen, ask: s.ask, state, connected: true,
      subagents: [...s.subs.values()].map((a) => ({ ...a, context: null, tokens: null, model: null, lastTs: s.seen })) };
  }

  function events(pid) {
    const now = Date.now();
    return (newest(pid)?.log || []).map((e) => (e.kind === 'tool' ? { ...e, running: !e.endTs, durationMs: (e.endTs || now) - e.ts } : e)).reverse();
  }

  return { report, merge, events, pidOf: (agent, session) => sessions.get(`${agent}:${session}`)?.pid || 0 };
}

module.exports = { createStatus, normalize };
