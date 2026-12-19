#!/usr/bin/env node
'use strict';
// Hook for agents other than Claude Code: node agent-hook.js <agent> <event>
// Tells the running Agent Monitor app what the agent is doing. For Codex it also passes on permission
// requests and prints the answer given in the app. It talks only to the app on this computer.
// It never allows or denies anything by itself: without an answer it prints nothing that decides, and the
// agent shows its own prompt. It always exits 0, so a missing app can't block an agent.
const at = Date.now();
const fs = require('fs');
const path = require('path');
const http = require('http');

const [agent, event] = process.argv.slice(2);
const SERVER_FILE = path.join(__dirname, '..', 'server.json');
const EVENT_WAIT_MS = 2500;
const asks = agent === 'codex' && event === 'PermissionRequest';

function finish(out) {
  // Antigravity wants a decision on Stop; anything but "continue" lets it stop. Gemini and Copilot read JSON.
  const text = out || (agent === 'antigravity' && event === 'Stop' ? '{"decision":"stop"}' : agent === 'codex' ? '' : '{}');
  if (text) process.stdout.write(text, () => process.exit(0)); else process.exit(0);
}
function alive(pid) { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } }

function post(server, url, body, ms) {
  return new Promise((resolve) => {
    const data = Buffer.from(JSON.stringify(body));
    const req = http.request({ host: '127.0.0.1', port: server.port, path: url, method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': data.length, 'x-agent-dock-token': server.token } }, (res) => {
      let text = '';
      res.setEncoding('utf8').on('data', (c) => { text += c; }).on('error', () => resolve(null)).on('end', () => {
        try { resolve(res.statusCode === 200 ? JSON.parse(text) : null); } catch { resolve(null); }
      });
    });
    req.on('error', () => resolve(null));
    setTimeout(() => { resolve(null); req.destroy(); }, ms);
    req.end(data);
  });
}

async function main() {
  let raw = '';
  for await (const c of process.stdin.setEncoding('utf8')) raw += c;
  const server = JSON.parse(fs.readFileSync(SERVER_FILE, 'utf8'));
  if (!server.port || !server.token || !alive(server.pid)) return finish();
  const payload = JSON.parse(raw.replace(/^\uFEFF/, ''));
  for (const k of ['tool_response', 'tool_result', 'toolResult', 'result']) delete payload[k];   // output isn't shown, so it isn't sent
  const base = { agent, event, at, pid: process.ppid };
  if (!asks) { await post(server, '/event', { ...base, payload }, EVENT_WAIT_MS); return finish(); }
  const r = await post(server, '/permission', { ...payload, ...base }, ((Number(server.waitSeconds) || 90) + 5) * 1000);
  const decision = r?.decision === 'allow' ? { behavior: 'allow' }
    : r?.decision === 'deny' ? { behavior: 'deny', message: r.message || 'Denied from Agent Monitor.' } : null;
  finish(decision && JSON.stringify({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision } }));
}
main().catch(() => finish());
