#!/usr/bin/env node
'use strict';
// Claude Code PermissionRequest hook for Agent Monitor.
// Forwards the permission request to the running Agent Monitor app and prints its decision.
// If the app is not running, unreachable, or does not answer in time, it prints nothing and
// exits 0, so Claude Code shows its normal permission prompt.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const CONFIG_DIR = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
const SERVER_FILE = path.join(CONFIG_DIR, 'agent-dock', 'server.json');
const DEFAULT_WAIT_SECONDS = 90;

function fallThrough() { process.exit(0); }

function readStdin() {
  return new Promise((resolve) => {
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (c) => { data += c; });
    process.stdin.on('end', () => resolve(data));
    process.stdin.on('error', () => resolve(data));
  });
}

function pidAlive(pid) {
  if (!pid) return true;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

function output(decision) {
  let d;
  if (decision.decision === 'allow') {
    d = { behavior: 'allow' };
    if (Array.isArray(decision.updatedPermissions) && decision.updatedPermissions.length) {
      d.updatedPermissions = decision.updatedPermissions;
    }
    if (decision.updatedInput) d.updatedInput = decision.updatedInput;   // answers to AskUserQuestion
  } else if (decision.decision === 'deny') {
    d = { behavior: 'deny', message: decision.message || 'Denied from Agent Monitor.' };
    if (decision.interrupt) d.interrupt = true;
  } else {
    return fallThrough(); // 'terminal' or anything unknown: normal prompt
  }
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: d } }), () => process.exit(0));
}

async function main() {
  let server;
  try { server = JSON.parse(fs.readFileSync(SERVER_FILE, 'utf8')); } catch { return fallThrough(); }
  if (!server || !server.port || !server.token || !pidAlive(server.pid)) return fallThrough();

  const raw = await readStdin();
  let payload;
  try { payload = JSON.parse(raw); } catch { return fallThrough(); }

  // Approving a plan from a hook isn't documented, and a plan needs reading: leave it to the terminal.
  if (payload.tool_name === 'ExitPlanMode') return fallThrough();

  const waitMs = (Number(server.waitSeconds) || DEFAULT_WAIT_SECONDS) * 1000;
  // Hard cap: whatever happens, give up a little after the server's own deadline.
  setTimeout(fallThrough, waitMs + 5000).unref();

  const body = Buffer.from(JSON.stringify(payload));
  const req = http.request({
    host: '127.0.0.1',
    port: server.port,
    path: '/permission',
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'content-length': body.length,
      'x-agent-dock-token': server.token,
    },
  }, (res) => {
    let data = '';
    res.setEncoding('utf8');
    res.on('data', (c) => { data += c; });
    res.on('end', () => {
      if (res.statusCode !== 200) return fallThrough();
      try { output(JSON.parse(data)); } catch { fallThrough(); }
    });
    res.on('error', fallThrough);
  });
  req.on('error', fallThrough);
  // Fail fast if the app is not accepting connections.
  req.on('socket', (s) => {
    const t = setTimeout(() => req.destroy(), 1500);
    s.once('connect', () => clearTimeout(t));
  });
  req.end(body);
}

main().catch(fallThrough);
