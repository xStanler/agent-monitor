'use strict';
// Reads what hooks/statusline.js saves: plan limits (5-hour / weekly) and per-session snapshots.
const fs = require('fs');
const path = require('path');
const os = require('os');

const AGENT_DOCK_DIR = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'agent-dock');
const LIMITS_FILE = path.join(AGENT_DOCK_DIR, 'limits.json');

const cache = new Map(); // file -> { mtime, data }
function readCached(file) {
  let st;
  try { st = fs.statSync(file); } catch { cache.delete(file); return null; }
  const hit = cache.get(file);
  if (hit && hit.mtime === st.mtimeMs) return hit.data;
  let data = null;
  try { data = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return hit ? hit.data : null; }
  cache.set(file, { mtime: st.mtimeMs, data });
  return data;
}

const live = (w, now) => (w && typeof w.pct === 'number' && !(w.resetsAt && w.resetsAt <= now) ? w : null);

// { updatedAt, sessionId, fiveHour: { pct, resetsAt } | null, sevenDay: ... } or null if never written.
// Windows whose reset time has passed come back as null.
function readLimits() {
  const d = readCached(LIMITS_FILE);
  if (!d) return null;
  const now = Date.now();
  return { ...d, fiveHour: live(d.fiveHour, now), sevenDay: live(d.sevenDay, now) };
}

function readStatuslineSnapshot(sessionId) {
  if (!sessionId || !/^[\w-]+$/.test(sessionId)) return null;
  return readCached(path.join(AGENT_DOCK_DIR, 'statusline', `${sessionId}.json`));
}

module.exports = { AGENT_DOCK_DIR, readLimits, readStatuslineSnapshot };
