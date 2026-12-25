'use strict';
// Claude Code sessions that have no terminal on this computer:
// - background sessions (`claude --bg`, the agent view), listed by `claude agents --json`;
// - cloud sessions (claude.ai/code) and Remote Control sessions of other computers, listed by claude.ai's
//   sessions API with the sign-in Claude Code keeps. That API is private and can change without notice;
//   when it fails those sessions are simply not shown. The sign-in is only read, never refreshed:
//   refreshing it here would sign Claude Code out. Claude Code refreshes it itself while it runs.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { run, findBin } = require('./platform/common');

const CLAUDE_DIR = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
const API = 'https://api.anthropic.com/v1/code/sessions?limit=60';
const BACKGROUND_EVERY_MS = 4000;
const CLOUD_EVERY_MS = 20000;
const STALE_MS = 12 * 3600e3;   // waiting this long: still listed, but no longer counted as needing you
const OLD_MS = 24 * 3600e3;     // waiting or idle this long: no longer listed (working ones always are)
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/;   // no leading '-', so never read as an option
const ZERO = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };

const readJson = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } };
// ~/.claude.json, which moves into CLAUDE_CONFIG_DIR when that is set.
function claudeJson() {
  return (process.env.CLAUDE_CONFIG_DIR && readJson(path.join(process.env.CLAUDE_CONFIG_DIR, '.claude.json')))
    || readJson(path.join(os.homedir(), '.claude.json')) || {};
}

// ---- background sessions ----
/** Rows of `claude agents --json` → sessions for the collector, which adds what their transcripts say. */
function backgroundFromRows(rows, now = Date.now(), jobState = readJobState) {
  if (!Array.isArray(rows)) return [];
  return rows.filter((x) => x && x.kind === 'background' && x.sessionId && SAFE_ID.test(String(x.id || ''))).map((x) => {
    const job = jobState(x.id) || {};
    const since = job.mtime || x.startedAt || 0;
    const state = String(x.state || x.status || '');
    const waiting = /block|wait|input|permission/i.test(state);
    const stale = waiting && now - since > STALE_MS;
    const busy = /work|run|busy/i.test(state);
    if (!busy && now - since > OLD_MS) return null;
    return {
      sessionId: x.sessionId, jobId: x.id, cwd: x.cwd || '', name: x.name || '', kind: 'background',
      status: waiting && !stale ? 'waiting' : busy ? 'busy' : 'idle',
      stale, needs: waiting ? String(job.needs || '') : '',
      startedAt: x.startedAt || 0, updatedAt: since, statusUpdatedAt: since,
    };
  }).filter(Boolean);
}
function readJobState(id) {
  const file = path.join(CLAUDE_DIR, 'jobs', id, 'state.json');
  try { return { ...readJson(file), mtime: fs.statSync(file).mtimeMs }; } catch { return null; }
}
async function listBackground() {
  const bin = process.platform === 'win32' ? 'claude' : findBin('claude');
  if (!bin) return [];
  const r = await run(bin, ['agents', '--json'], { timeout: 15000 });
  try { return r.ok ? backgroundFromRows(JSON.parse(r.stdout)) : []; } catch { return []; }
}

// ---- cloud and Remote Control sessions ----
let signIn = null;   // { token, expiresAt }, kept in memory only
async function readSignIn() {
  if (signIn && signIn.expiresAt - Date.now() > 60e3) return signIn;
  let raw = null;
  if (process.platform === 'darwin') {
    const r = await run('/usr/bin/security', ['find-generic-password', '-s', 'Claude Code-credentials', '-w'], { timeout: 10000 });
    raw = r.ok ? r.stdout : null;
  } else {
    try { raw = fs.readFileSync(path.join(CLAUDE_DIR, '.credentials.json'), 'utf8'); } catch { /* not signed in */ }
  }
  let o = null;
  try { o = JSON.parse(raw).claudeAiOauth; } catch { /* none, or another kind of sign-in */ }
  // Expired: wait for Claude Code to refresh it.
  signIn = o && o.accessToken && (!o.expiresAt || o.expiresAt - Date.now() > 60e3) ? { token: o.accessToken, expiresAt: o.expiresAt || Infinity } : null;
  return signIn;
}

/** One row of the sessions API → a session in the shape the windows show. */
function cloudSession(r, now = Date.now()) {
  const updated = Date.parse(r.last_event_at || r.updated_at) || 0;
  const cloud = r.environment_kind === 'anthropic_cloud';
  const b = r.status_bucket;
  const state = b === 'working' ? { kind: 'working', label: 'Working', detail: '' }
    : b === 'blocked' ? { kind: now - updated > STALE_MS ? 'idle' : 'input', label: 'Waiting for you', detail: '' }
      : b === 'review_ready' ? { kind: 'idle', label: 'Ready for review', detail: '' }
        : b === 'failed' ? { kind: 'idle', label: 'Failed', detail: '' }
          : { kind: 'idle', label: 'Idle', detail: '' };
  if (!cloud && r.connection_status === 'disconnected') state.detail = 'its computer is offline';
  const cu = r.external_metadata && r.external_metadata.context_usage;
  const context = cu && cu.max_tokens > 0
    ? { tokens: cu.used_tokens || 0, limit: cu.max_tokens, pct: Math.min(100, Math.round(((cu.used_tokens || 0) / cu.max_tokens) * 100)) } : null;
  return {
    id: r.id, pid: 0, remote: true,
    name: r.title || (cloud ? 'Cloud session' : 'Remote session'), cwd: '',
    kind: cloud ? 'cloud' : 'remote', place: cloud ? 'Cloud' : 'Other computer',
    url: 'https://claude.ai/code/session_' + r.id.replace(/^[a-z]+_/, ''),
    status: 'remote', since: updated, startedAt: Date.parse(r.created_at) || 0,
    state: { ...state, from: null }, ask: '',
    model: (r.config && r.config.model) || (r.external_metadata && r.external_metadata.model) || null,
    context, tokens: { ...ZERO }, lastTs: updated, subagents: [],
  };
}
/** Active sessions, without those of this computer: those are shown from its own files. */
function cloudFromRows(rows, machineId, now = Date.now()) {
  if (!Array.isArray(rows)) return [];
  return rows.filter((r) => r && r.status === 'active' && SAFE_ID.test(String(r.id || ''))
    && !(machineId && (r.tags || []).includes('machine-id:' + machineId))
    && now - (Date.parse(r.last_event_at || r.updated_at) || 0) <= OLD_MS).map((r) => cloudSession(r, now));
}
/** Headers for claude.ai with the sign-in from readSignIn(). */
function apiHeaders(auth) {
  const acct = claudeJson();
  const headers = { Authorization: `Bearer ${auth.token}`, 'anthropic-version': '2023-06-01', 'anthropic-beta': 'ccr-byoc-2025-07-29' };
  if (acct.oauthAccount && acct.oauthAccount.organizationUuid) headers['x-organization-uuid'] = acct.oauthAccount.organizationUuid;
  return headers;
}
async function listCloud(onRows) {
  const auth = await readSignIn();
  if (!auth) return [];
  const res = await fetch(API, { headers: apiHeaders(auth), signal: AbortSignal.timeout(15000) });
  if (res.status === 401) { signIn = null; return []; }
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const rows = (await res.json()).data;
  if (onRows) onRows(rows);
  return cloudFromRows(rows, claudeJson().remoteControlMachineId);
}

/**
 * Polls both lists while enabled. Never throws; a failed poll keeps the last good list a while.
 * The cloud list is also read while usage() is on, and its raw rows go to onRows (usage.js counts their tokens).
 */
function watchRemote({ enabled, onChange, usage = () => false, onRows = null }) {
  let bg = [], cloud = [], cloudOk = 0, stopped = false;
  const timers = {};
  const loop = (every, fn, on = enabled) => {
    const tick = async () => {
      if (stopped) return;
      if (on()) { try { await fn(); } catch { /* next time */ } }
      if (!stopped) timers[every] = setTimeout(tick, every);
    };
    tick();
  };
  loop(BACKGROUND_EVERY_MS, async () => { bg = await listBackground(); });
  loop(CLOUD_EVERY_MS, async () => {
    try { cloud = await listCloud(onRows); cloudOk = Date.now(); onChange(); }
    catch (e) { if (Date.now() - cloudOk > 3 * CLOUD_EVERY_MS) { cloud = []; onChange(); } throw e; }
  }, () => enabled() || usage());
  return {
    background: () => (enabled() ? bg : []),
    cloud: () => (enabled() ? cloud : []),
    stop() { stopped = true; for (const t of Object.values(timers)) clearTimeout(t); },
  };
}

/** Cloud sessions minus those running on this computer, which are shown from their session files.
 *  Local files name them session_X (bridgeSessionId), claude.ai names them cse_X. */
function withoutLocal(cloud, local) {
  const bare = (id) => String(id || '').replace(/^[a-z]+_/, '');
  const here = new Set(local.map((s) => bare(s.bridge)).filter(Boolean));
  return cloud.filter((s) => !here.has(bare(s.id)));
}

/** Where clicking a session without a local terminal goes: { url } for claude.ai, { attach: jobId } for a
 *  background one, {} otherwise. Checked again here, as the result goes into a URL or a shell command. */
function openTarget(s) {
  if (s.url && /^https:\/\/claude\.ai\/code\/session_[A-Za-z0-9_-]+$/.test(s.url)) return { url: s.url };
  if (s.jobId && SAFE_ID.test(s.jobId)) return { attach: s.jobId };
  return {};
}

module.exports = { watchRemote, backgroundFromRows, cloudFromRows, cloudSession, withoutLocal, openTarget, readSignIn, apiHeaders };
