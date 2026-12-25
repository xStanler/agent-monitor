'use strict';
// Usage of the whole account, for the Home page. Three sources, each counted once:
// - this computer: the Claude Code transcripts in ~/.claude/projects (history.js, collector.js);
// - cloud sessions: their running totals in claude.ai's sessions list (external_metadata.usage), which
//   remote.js already fetches. They drop off that list after a while, so the last totals seen are kept on disk;
// - other computers: Anthropic keeps no per-device token counts, so each copy of this app writes its own totals
//   to a folder the user already syncs (Dropbox, OneDrive, iCloud Drive...) and reads the others' files from there.
//   It holds token and activity counts, model names, the computer's name and system. No folder names, titles or prompts.
// Plan limits (5-hour and weekly %) come from claude.ai's usage endpoint, which is account-wide. When that is
// off or fails, the statusline's last values from this computer are used.
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { writeAtomic } = require('./json-file');

const SYNC_SUBDIR = 'agent-monitor-usage';
const FILE_VERSION = 1;
const SAFE_DEVICE = /^[A-Za-z0-9-]{8,64}$/;
const LIMITS_URL = 'https://api.anthropic.com/api/oauth/usage';
const LIMITS_EVERY_MS = 3 * 60e3;

const num = (x) => (Number.isFinite(Number(x)) ? Number(x) : 0);
const dayKey = (ts) => {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

// ---- plan limits ----
/** claude.ai's /api/oauth/usage → { fiveHour, sevenDay } like limits.js gives, or null if it has neither. */
function limitsFromApi(j, now = Date.now()) {
  if (!j || typeof j !== 'object') return null;
  const win = (w) => {
    if (!w || typeof w !== 'object') return null;
    const pct = Number.isFinite(w.utilization_precise) ? w.utilization_precise : w.utilization;
    if (!Number.isFinite(pct)) return null;
    const resetsAt = Date.parse(w.resets_at) || null;
    return resetsAt && resetsAt <= now ? null : { pct: Math.max(0, Math.min(100, pct)), resetsAt };
  };
  const fiveHour = win(j.five_hour), sevenDay = win(j.seven_day);
  return fiveHour || sevenDay ? { fiveHour, sevenDay, account: true, updatedAt: now } : null;
}

// ---- cloud sessions ----
/** Rows of the sessions API → token totals of the cloud sessions among them. */
function cloudEntries(rows) {
  if (!Array.isArray(rows)) return [];
  return rows.filter((r) => r && r.environment_kind === 'anthropic_cloud' && r.id && r.external_metadata && r.external_metadata.usage).map((r) => {
    const u = r.external_metadata.usage;
    const e = { input: num(u.input_tokens), output: num(u.output_tokens), cacheRead: num(u.cache_read_tokens), cacheWrite: num(u.cache_write_tokens) };
    const ts = Date.parse(r.last_event_at || r.updated_at || r.created_at) || 0;
    return { id: String(r.id), ts, ...e, total: e.input + e.output + e.cacheRead + e.cacheWrite };
  }).filter((e) => e.ts && e.total > 0);
}
/** Keeps the newest totals of every cloud session seen. A session's tokens count on the day it was last active. */
function mergeCloud(cache, entries) {
  const out = { ...(cache || {}) };
  for (const e of entries) {
    const was = out[e.id];
    if (!was || e.ts >= was.ts) out[e.id] = { ts: e.ts, input: e.input, output: e.output, cacheRead: e.cacheRead, cacheWrite: e.cacheWrite, total: e.total };
  }
  return out;
}

// ---- this computer's file in the shared folder ----
/** What this computer writes for the others: per-day and all-time numbers only. */
function deviceFile({ deviceId, name, platform, history, today, now = Date.now() }) {
  const days = ((history && history.days) || []).map((d) => ({ key: d.key, total: num(d.total), output: num(d.output) }));
  if (today && today.key) {
    const i = days.findIndex((d) => d.key === today.key);
    const t = { key: today.key, total: num(today.total), output: num(today.output) };
    if (i >= 0) days[i] = t; else days.push(t);
  }
  const a = (history && history.allTime) || null;
  return {
    v: FILE_VERSION, deviceId, name: String(name || '').slice(0, 60), platform, updatedAt: now, days,
    allTime: a ? {
      total: num(a.total), input: num(a.input), output: num(a.output), cacheRead: num(a.cacheRead),
      sessions: num(a.sessions), prompts: num(a.prompts), subagents: num(a.subagents),
      toolCalls: num(a.toolCalls), toolErrors: num(a.toolErrors), since: num(a.since),
      models: (a.models || []).map((m) => ({ model: String(m.model), total: num(m.total), output: num(m.output) })),
    } : null,
    dayTotals: (history && history.dayTotals) || {},
    waits: history && history.waits ? { totalWaitMs: num(history.waits.totalWaitMs), longestWaitMs: num(history.waits.longestWaitMs), count: num(history.waits.count) } : null,
  };
}
/** A file read from the shared folder, or null when it is not one of ours. */
function parseDeviceFile(j) {
  if (!j || j.v !== FILE_VERSION || !SAFE_DEVICE.test(String(j.deviceId || '')) || !Array.isArray(j.days)) return null;
  return j;
}

// ---- adding it up ----
const ZERO = () => ({ total: 0, output: 0 });
/**
 * Combines this computer with the other computers' files and the cloud sessions.
 *   here:    { days: [{ key, total, output }], today: { key, total, output, ... }, history: History.get() | null }
 *   devices: parsed files of the OTHER computers
 *   cloud:   mergeCloud() result, or null when the account is not read
 * Returns per-day totals with their parts, today's totals, the all-time figures and one row per source.
 */
function combine({ here, devices = [], cloud = null }) {
  const keys = here.days.map((d) => d.key);
  const todayKey = here.today && here.today.key;
  const parts = (key) => {
    const own = key === todayKey ? here.today : here.days.find((d) => d.key === key) || ZERO();
    const others = ZERO();
    for (const dev of devices) {
      const d = dev.days.find((x) => x.key === key);
      if (d) { others.total += num(d.total); others.output += num(d.output); }
    }
    const cl = ZERO();
    for (const c of Object.values(cloud || {})) if (dayKey(c.ts) === key) { cl.total += c.total; cl.output += c.output; }
    return { here: { total: num(own.total), output: num(own.output) }, others, cloud: cl };
  };
  const days = keys.map((key) => {
    const p = parts(key);
    return { key, total: p.here.total + p.others.total + p.cloud.total, output: p.here.output + p.others.output + p.cloud.output, parts: p };
  });
  // Just after midnight the history has no column for today yet.
  const sumOf = (key, p) => ({ key, total: p.here.total + p.others.total + p.cloud.total, output: p.here.output + p.others.output + p.cloud.output, parts: p });
  const today = days.find((d) => d.key === todayKey) || sumOf(todayKey, parts(todayKey));

  // All time: this computer's history, plus what the others last wrote, plus every cloud session seen.
  const h = here.history && here.history.allTime;
  let allTime = null;
  if (h) {
    const sum = { total: h.total, input: h.input, output: h.output, cacheRead: h.cacheRead, sessions: h.sessions, prompts: h.prompts,
      subagents: h.subagents, toolCalls: h.toolCalls, toolErrors: h.toolErrors, since: h.since };
    const models = new Map((h.models || []).map((m) => [m.model, { ...m }]));
    const dayTotals = { ...((here.history && here.history.dayTotals) || {}) };
    const waits = { ...((here.history && here.history.waits) || { totalWaitMs: 0, longestWaitMs: 0, count: 0 }) };
    for (const dev of devices) {
      const a = dev.allTime;
      if (a) {
        for (const k of ['total', 'input', 'output', 'cacheRead', 'sessions', 'prompts', 'subagents', 'toolCalls', 'toolErrors']) sum[k] += num(a[k]);
        if (a.since && (!sum.since || a.since < sum.since)) sum.since = a.since;
        for (const m of a.models || []) {
          const x = models.get(m.model) || { model: m.model, total: 0, output: 0 };
          x.total += num(m.total); x.output += num(m.output); models.set(m.model, x);
        }
      }
      for (const [k, t] of Object.entries(dev.dayTotals || {})) dayTotals[k] = (dayTotals[k] || 0) + num(t);
      if (dev.waits) {
        waits.totalWaitMs += num(dev.waits.totalWaitMs); waits.count += num(dev.waits.count);
        waits.longestWaitMs = Math.max(waits.longestWaitMs, num(dev.waits.longestWaitMs));
      }
    }
    for (const c of Object.values(cloud || {})) {
      sum.total += c.total; sum.input += c.input + c.cacheWrite; sum.output += c.output; sum.cacheRead += c.cacheRead; sum.sessions++;
      const k = dayKey(c.ts);
      dayTotals[k] = (dayTotals[k] || 0) + c.total;
      if (!sum.since || c.ts < sum.since) sum.since = c.ts;
    }
    const busiest = Object.entries(dayTotals).sort((x, y) => y[1] - x[1])[0];
    allTime = {
      ...sum,
      dayTotals,
      activeDays: Object.values(dayTotals).filter((t) => t > 0).length,
      busiestDay: busiest ? { key: busiest[0], total: busiest[1] } : null,
      models: [...models.values()].filter((m) => m.total > 0).sort((x, y) => y.total - x.total),
      waits,
    };
  }

  const sum30 = (pick) => days.reduce((n, d) => n + pick(d.parts).total, 0);
  const sources = [{ kind: 'here', today: today.parts.here.total, days: sum30((p) => p.here), updatedAt: null }];
  for (const dev of devices) {
    const t = dev.days.find((d) => d.key === todayKey);
    sources.push({ kind: 'other', name: dev.name || 'Other computer', today: t ? num(t.total) : 0,
      days: dev.days.filter((d) => keys.includes(d.key)).reduce((n, d) => n + num(d.total), 0), updatedAt: num(dev.updatedAt) });
  }
  if (Object.keys(cloud || {}).length) sources.push({ kind: 'cloud', today: today.parts.cloud.total, days: sum30((p) => p.cloud), updatedAt: null });
  return { days, today, allTime, sources };
}

// ---- reading and writing ----
/**
 * Keeps the account-wide numbers up to date. Never throws.
 *   getSettings() → { accountUsage, usageSyncDir, deviceId }
 *   readSignIn()  → { token, expiresAt } | null (remote.js; read only, never refreshed)
 *   headers(auth) → request headers for claude.ai
 */
function watchUsage({ getSettings, readSignIn, headers, cachePath, onChange, name, platform }) {
  let limits = null, limitsAt = 0, limitsTimer = null, stopped = false;
  let cloud = null, cloudAt = 0, devices = [], lastWritten = '';
  // Cloud totals count only while the account answers; offline or signed out, Home says it is this computer only.
  const accountOk = () => getSettings().accountUsage !== false && Date.now() - Math.max(cloudAt, limitsAt) < 10 * 60e3;
  try { cloud = JSON.parse(fs.readFileSync(cachePath, 'utf8')).sessions || {}; } catch { cloud = {}; }

  async function pollLimits() {
    if (stopped) return;
    try {
      if (getSettings().accountUsage !== false) {
        const auth = await readSignIn();
        if (auth) {
          const res = await fetch(LIMITS_URL, { headers: headers(auth), signal: AbortSignal.timeout(15000) });
          if (res.ok) { limits = limitsFromApi(await res.json()); limitsAt = Date.now(); onChange(); }
        }
      }
    } catch { /* offline: keep the last values a while */ }
    if (Date.now() - limitsAt > 3 * LIMITS_EVERY_MS && limits) { limits = null; onChange(); }
    if (!stopped) limitsTimer = setTimeout(pollLimits, LIMITS_EVERY_MS);
  }
  pollLimits();

  function addCloudRows(rows) {
    cloudAt = Date.now();
    const entries = cloudEntries(rows);
    if (!entries.length) return;
    const next = mergeCloud(cloud, entries);
    if (JSON.stringify(next) === JSON.stringify(cloud)) return;
    cloud = next;
    try { writeAtomic(cachePath, JSON.stringify({ v: 1, sessions: cloud })); } catch { /* next time */ }
  }

  /** Writes this computer's file and reads the others'. Call after each history refresh. */
  async function sync(history, today) {
    const s = getSettings();
    const dir = s.usageSyncDir && path.join(s.usageSyncDir, SYNC_SUBDIR);
    if (!dir || !SAFE_DEVICE.test(String(s.deviceId || '')) || !path.isAbsolute(s.usageSyncDir)) { devices = []; return; }
    try {
      const mine = deviceFile({ deviceId: s.deviceId, name, platform, history, today });
      const body = JSON.stringify({ ...mine, updatedAt: 0 });
      // Unchanged numbers are not rewritten, so the sync service has nothing to upload, but the file is
      // refreshed every hour so the others can tell it is still current.
      const old = Date.now() - (sync.writtenAt || 0) > 3600e3;
      if (body !== lastWritten || old) {
        writeAtomic(path.join(dir, s.deviceId + '.json'), JSON.stringify(mine, null, 1));
        lastWritten = body; sync.writtenAt = Date.now();
      }
      const found = [];
      for (const f of await fsp.readdir(dir)) {
        if (!f.endsWith('.json') || f === s.deviceId + '.json') continue;
        try {
          const d = parseDeviceFile(JSON.parse(await fsp.readFile(path.join(dir, f), 'utf8')));
          if (d && d.deviceId !== s.deviceId && d.deviceId + '.json' === f) found.push(d);
        } catch { /* half-synced or not ours */ }
      }
      devices = found.sort((a, b) => String(a.name).localeCompare(String(b.name)));
    } catch { devices = []; }
  }

  return {
    limits: () => (getSettings().accountUsage !== false ? limits : null),
    cloud: () => (accountOk() ? cloud : null),
    devices: () => (getSettings().usageSyncDir ? devices : []),
    addCloudRows,
    sync,
    stop() { stopped = true; clearTimeout(limitsTimer); },
  };
}

module.exports = { limitsFromApi, cloudEntries, mergeCloud, deviceFile, parseDeviceFile, combine, watchUsage, SYNC_SUBDIR };
