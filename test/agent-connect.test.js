'use strict';
// Connecting other agents, the hook script and the reports. Everything happens in temp folders.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { create } = require('../src/agent-connect');
const { createStatus, normalize } = require('../src/agent-status');
const { ApprovalServer } = require('../src/approvals');

function setup(t, opts = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'am connect-'));   // a space on purpose
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  for (const d of ['.codex', '.gemini/antigravity-cli', '.copilot', '.config/opencode']) fs.mkdirSync(path.join(home, d), { recursive: true });
  return { home, c: create({ home, env: {}, hasNode: true, ...opts }), f: (...p) => path.join(home, ...p), read: (...p) => JSON.parse(fs.readFileSync(path.join(home, ...p), 'utf8')) };
}
const ALL = ['codex', 'gemini', 'antigravity', 'copilot', 'opencode'];

test('connect and disconnect leave everything else alone', (t) => {
  const { c, f, read } = setup(t);
  const codex = { description: 'mine', hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo theirs' }] }] } };
  const gemini = { theme: 'x', hooks: { BeforeTool: [{ matcher: 'a', hooks: [{ type: 'command', command: 'echo theirs' }] }] }, z: 1 };
  fs.writeFileSync(f('.codex/hooks.json'), JSON.stringify(codex, null, 4));
  fs.writeFileSync(f('.gemini/settings.json'), JSON.stringify(gemini, null, 2) + '\n');
  const before = [f('.codex/hooks.json'), f('.gemini/settings.json')].map((x) => fs.readFileSync(x, 'utf8'));
  for (const id of ALL) { assert.deepEqual(c.set(id, true), { ok: true }, id); c.set(id, true); }
  assert.ok(c.list(ALL).every((a) => a.on && !a.error));
  assert.equal(read('.codex/hooks.json').hooks.Stop.length, 2);   // theirs and ours, once
  assert.equal(read('.gemini/settings.json').hooks.BeforeTool[0].hooks[0].command, 'echo theirs');
  assert.ok(!('preToolUse' in read('.copilot/hooks/agent-monitor.json').hooks));   // would block tools when it can't start
  assert.ok(!fs.readFileSync(f('.config/opencode/plugins/agent-monitor.js'), 'utf8').includes('__SERVER_FILE__'));
  assert.match(fs.readFileSync(f('.config/opencode/.npmrc'), 'utf8'), /^audit=false$/m);
  for (const id of ALL) assert.equal(c.set(id, false).ok, true);
  assert.ok(!fs.existsSync(f('.config/opencode/.npmrc')));
  assert.ok(c.list(ALL).every((a) => !a.on));
  assert.deepEqual([f('.codex/hooks.json'), f('.gemini/settings.json')].map((x) => fs.readFileSync(x, 'utf8')), before);
  assert.ok(!fs.existsSync(f('.copilot/hooks/agent-monitor.json')) && !fs.existsSync(f('.config/opencode/plugins/agent-monitor.js')));
});

test('settings that cannot be read and files of others are not touched', (t) => {
  const { c, f } = setup(t);
  fs.writeFileSync(f('.gemini/settings.json'), '{ // comment\n}');
  assert.equal(c.set('gemini', true).ok, false);
  assert.equal(fs.readFileSync(f('.gemini/settings.json'), 'utf8'), '{ // comment\n}');
  fs.mkdirSync(f('.config/opencode/plugins'), { recursive: true });
  fs.writeFileSync(f('.config/opencode/plugins/agent-monitor.js'), 'mine');
  assert.equal(c.set('opencode', true).ok, false); c.set('opencode', false);
  assert.equal(fs.readFileSync(f('.config/opencode/plugins/agent-monitor.js'), 'utf8'), 'mine');
});

// The registered command, run by the system shell like an agent would.
async function runHook(cmd, payload) {
  const p = spawn(cmd, { shell: true, windowsHide: true });
  let out = '';
  p.stdout.on('data', (d) => { out += d; });
  p.stdin.end(JSON.stringify(payload));
  const code = await new Promise((r) => p.on('close', r));
  return { out, code };
}

test('the hook passes answers on, and decides nothing without one', async (t) => {
  const { home, c } = setup(t);
  for (const id of ALL) c.set(id, true);
  const ask = { session_id: 's1', cwd: home, tool_name: 'Bash', tool_input: { command: 'rm x' } };
  const cmd = c.command('codex', 'PermissionRequest');
  assert.deepEqual(await runHook(cmd, ask), { out: '', code: 0 });   // the app is not running
  const server = new ApprovalServer({ configDir: path.join(home, '.claude') });
  await server.start({ waitSeconds: 5 });
  t.after(() => server.stop());
  const reports = [];
  server.onReport = async (r) => { reports.push(r); };
  const answer = (d) => server.once('request', (r) => { assert.equal(r.full, 'rm x'); assert.equal(r.agent, 'codex'); server.decide(r.id, d); });
  answer('allow');
  assert.deepEqual(JSON.parse((await runHook(cmd, ask)).out).hookSpecificOutput, { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } });
  answer('deny');
  assert.equal(JSON.parse((await runHook(cmd, ask)).out).hookSpecificOutput.decision.behavior, 'deny');
  answer('terminal');
  assert.equal((await runHook(cmd, ask)).out, '');
  assert.equal((await runHook(c.command('gemini', 'AfterTool'), { session_id: 'g', tool_name: 'x', tool_response: 'secret' })).out, '{}');
  assert.ok(!JSON.stringify(reports).includes('secret'));
  assert.equal((await runHook(c.command('antigravity', 'Stop'), { conversationId: 'a' })).out, '{"decision":"stop"}');
  // Without Node the app runs the script itself.
  const own = create({ home, env: {}, hasNode: false, appExe: process.execPath });
  own.set('gemini', true);
  assert.equal((await runHook(own.command('gemini', 'AfterTool'), { session_id: 'g' })).out, '{}');
});

test('reports become a status', async () => {
  let pids = new Map();
  const s = createStatus({ owner: (pid) => pids.get(pid) || 0, refresh: async () => { pids = new Map([[99, 7]]); } });
  const base = { pid: 7, agent: { id: 'codex', name: 'Codex' }, name: 'Codex', cwd: '', state: { kind: 'running' }, subagents: [] };
  let at = Date.now() - 1000;
  const say = (event, p = {}) => s.report({ agent: 'codex', event, at: at++, pid: 99, payload: { session_id: 'x', cwd: '/a/proj', model: 'm1', ...p } });
  assert.equal(s.merge(base), base);
  await say('SessionStart');
  assert.deepEqual([s.merge(base).state.kind, s.merge(base).name, s.merge(base).model], ['idle', 'proj', 'm1']);
  await say('UserPromptSubmit', { prompt: 'go' });
  await say('PreToolUse', { tool_name: 'Bash', tool_input: { command: 'ls' }, tool_use_id: 't' });
  assert.equal(s.merge(base).state.detail, 'Bash: ls');
  await say('PermissionRequest', { tool_name: 'Bash', tool_input: { command: 'ls' } });
  assert.equal(s.merge(base).state.kind, 'permission');
  await say('PostToolUse', { tool_name: 'Bash', tool_use_id: 't' });
  assert.equal(s.merge(base).state.kind, 'working');
  await say('SubagentStart', { agent_id: 'b', agent_type: 'worker' });
  await say('Stop', { agent_id: 'b' });
  assert.equal(s.merge(base).subagents.length, 1);
  await say('Stop', { last_assistant_message: 'Done.\n\nShould I push it?' });
  const end = s.merge(base);
  assert.deepEqual([end.state.kind, end.ask, end.subagents.length, end.status], ['idle', 'Should I push it?', 0, 'idle']);
  at -= 500; await say('PreToolUse', { tool_name: 'Bash', tool_use_id: 'old' });   // overtaken by Stop
  assert.equal(s.merge(base).state.kind, 'idle');
  assert.deepEqual(s.events(7).map((e) => e.kind), ['text', 'tool', 'prompt']);
  await say('SessionEnd');
  assert.equal(s.merge(base), base);
});

test('each agent\'s own field names are understood', () => {
  assert.equal(normalize('copilot', 'notification', { sessionId: 'a', notification_type: 'permission_prompt', message: 'Run ls?' }).detail, 'Run ls?');
  assert.deepEqual(['session', 'name', 'detail'].map((k) => normalize('antigravity', 'PreToolUse', { conversationId: 'c', toolCall: { name: 'run_command', args: { CommandLine: 'npm test' } } })[k]), ['c', 'run_command', 'npm test']);
  assert.equal(normalize('antigravity', 'Stop', { conversationId: 'c', rootConversationId: 'r' }), null);
  assert.equal(normalize('gemini', 'Notification', { session_id: 'g', notification_type: 'ToolPermission', message: 'm' }).type, 'asks');
});
