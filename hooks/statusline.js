#!/usr/bin/env node
'use strict';
// Claude Code statusLine command for Agent Monitor.
// Reads the statusline JSON from stdin, saves plan limits and a per-session snapshot
// under <CLAUDE_CONFIG_DIR or ~/.claude>/agent-dock/, then prints a one-line status. If you had your own
// status line (saved in statusline-original.json), runs it with the same input and prints its output instead.
// Schema: https://code.claude.com/docs/en/statusline
const fs = require('fs');
const path = require('path');
const os = require('os');

const DOCK_DIR = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'agent-dock');

function writeAtomic(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(obj));
  fs.renameSync(tmp, file);
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

// { used_percentage, resets_at (epoch seconds) } -> { pct, resetsAt (epoch ms) } | undefined
function windowOf(w) {
  if (!w || typeof w.used_percentage !== 'number') return undefined;
  return { pct: w.used_percentage, resetsAt: typeof w.resets_at === 'number' ? w.resets_at * 1000 : null };
}

function shortModel(m) {
  if (!m) return '';
  const x = /claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-|\[|$)/.exec(m.id || '');
  if (x) return x[1][0].toUpperCase() + x[1].slice(1) + ' ' + x[2] + (x[3] ? '.' + x[3] : '');
  return m.display_name || m.id || '';
}

function save(p) {
  const now = Date.now();
  const rl = p.rate_limits || {};
  const prev = readJson(path.join(DOCK_DIR, 'limits.json')) || {};
  const limits = {
    updatedAt: now,
    sessionId: p.session_id || prev.sessionId || null,
    fiveHour: windowOf(rl.five_hour) ?? prev.fiveHour ?? null,
    sevenDay: windowOf(rl.seven_day) ?? prev.sevenDay ?? null,
  };
  if (rl.five_hour || rl.seven_day || !fs.existsSync(path.join(DOCK_DIR, 'limits.json'))) {
    writeAtomic(path.join(DOCK_DIR, 'limits.json'), limits);
  }

  if (p.session_id && /^[\w-]+$/.test(p.session_id)) {
    const cw = p.context_window || {};
    writeAtomic(path.join(DOCK_DIR, 'statusline', `${p.session_id}.json`), {
      updatedAt: now,
      sessionId: p.session_id,
      sessionName: p.session_name || null,
      cwd: p.cwd || p.workspace?.current_dir || null,
      version: p.version || null,
      model: p.model ? { id: p.model.id || null, displayName: p.model.display_name || null } : null,
      context: {
        size: cw.context_window_size ?? null,
        usedPct: cw.used_percentage ?? null,
        totalInput: cw.total_input_tokens ?? null,
        totalOutput: cw.total_output_tokens ?? null,
        currentUsage: cw.current_usage || null,
      },
      cost: p.cost || null,
      effort: p.effort?.level || null,
      fastMode: !!p.fast_mode,
      rateLimits: { fiveHour: windowOf(rl.five_hour) || null, sevenDay: windowOf(rl.seven_day) || null },
    });
  }
  return limits;
}

function line(p, limits) {
  const parts = [];
  const m = shortModel(p.model);
  if (m) parts.push(m);
  const pct = p.context_window?.used_percentage;
  if (typeof pct === 'number') parts.push(`ctx ${Math.round(pct)}%`);
  const now = Date.now();
  const live = (w) => w && !(w.resetsAt && w.resetsAt <= now);
  if (live(limits?.fiveHour)) parts.push(`5h ${Math.round(limits.fiveHour.pct)}%`);
  if (live(limits?.sevenDay)) parts.push(`7d ${Math.round(limits.sevenDay.pct)}%`);
  return parts.join(' · ') || 'Claude Code';
}

// The output of the user's own status line, or null if there is none or it failed.
function original() {
  const command = readJson(path.join(DOCK_DIR, 'statusline-original.json'))?.command;
  if (!command) return null;
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const r = require('child_process').spawnSync('/bin/sh', ['-c', command], { input, env, timeout: 5000 });
  return r.status === 0 ? r.stdout : null;
}

let input = '';
let done = false;
function finish() {
  if (done) return;
  done = true;
  let out = 'Claude Code';
  try {
    const p = JSON.parse(input || '{}');
    let limits = null;
    try { limits = save(p); } catch { /* never block the status line on disk errors */ }
    out = line(p, limits);
  } catch { /* bad input: print the fallback */ }
  process.stdout.write(original() ?? out + '\n');
}
process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => { input += c; });
process.stdin.on('end', finish);
process.stdin.on('error', finish);
setTimeout(() => { finish(); process.exit(0); }, 1500).unref();
