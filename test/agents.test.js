'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const { matchAgent, findSessions, parsePs, allAgents, startCommand, watchAgents } = require('../src/agents');
const id = (name, line, extra) => matchAgent(name, line, allAgents(extra))?.id || null;

test('recognises agents by program, npm package and linked script', () => {
  assert.equal(id('codex.exe', '"C:\\x y\\codex.exe" "fix the bug"'), 'codex');
  assert.equal(id('node.exe', '"C:\\Program Files\\nodejs\\node.exe" "C:\\npm\\node_modules\\@google\\gemini-cli\\bundle\\gemini.js" -i hi'), 'gemini');
  assert.equal(id('/usr/bin/node', '/usr/bin/node --no-warnings /usr/local/bin/qwen'), 'qwen');
  assert.equal(id('python3.12', 'python3.12 /home/a/.local/bin/aider --model x'), 'aider');
  assert.equal(id('node', 'node --require /x/hook.js /usr/lib/node_modules/opencode-ai/bin/opencode'), 'opencode');
  assert.equal(id('goose', 'goose session'), 'goose');
});
test('leaves out servers, one-off runs and unrelated programs', () => {
  for (const [n, l] of [['codex', 'codex app-server'], ['codex', 'codex exec "do it"'], ['gemini', 'gemini -p hi'], ['copilot', 'copilot --acp'],
    ['opencode', 'opencode serve --port 1'], ['droid', 'droid --version'], ['node', 'node server.js codex'], ['node', 'node'], ['vim', 'vim codex'], ['codex', 'codex mcp-server']]) assert.equal(id(n, l), null, l);
  assert.equal(id('codex', 'codex "exec plan" -p work'), 'codex');   // -p is a profile there
});
test('counts a launcher and its child once, and only in a terminal', () => {
  const gem = { pid: 3, ppid: 2, name: 'node.exe', line: 'node x/node_modules/@openai/codex/bin/codex.js' };
  const child = { pid: 4, ppid: 3, name: 'codex.exe', line: 'codex.exe' };
  const sh = { pid: 2, ppid: 1, name: 'pwsh.exe' };
  assert.deepEqual(findSessions([sh, gem, child], undefined, true).map((s) => s.pid), [3]);
  assert.deepEqual(findSessions([{ ...sh, name: 'Code.exe' }, gem, child], undefined, true), []);
  assert.deepEqual(findSessions([{ pid: 5, ppid: 1, tty: '?', name: 'amp', line: 'amp' }, { pid: 6, ppid: 1, tty: 'pts/1', name: 'amp', line: 'amp' }], undefined, false).map((s) => s.pid), [6]);
});
test('reads ps output', () => {
  const [a, b] = parsePs('  10   1 ttys001    01:05 codex\n  11  10 ?? 2-03:00:00 /usr/bin/node /x/gemini\nbad line\n', 1e9);
  assert.deepEqual([a.pid, a.tty, a.started, a.name], [10, 'ttys001', 1e9 - 65000, 'codex']);
  assert.equal(b.started, 1e9 - (2 * 86400 + 3 * 3600) * 1000);
});
test('own commands and start commands', () => {
  assert.equal(id('my-agent', 'my-agent', 'my-agent, codex, bad;name'), 'own-my-agent');
  assert.equal(allAgents('bad;name, $(x)').length, allAgents().length);
  assert.equal(startCommand('gemini', true).command, 'gemini -i');
  assert.equal(startCommand('gemini', false).command, 'gemini');
  assert.equal(startCommand('aider', true).takesPrompt, false);
  assert.equal(startCommand('nope', true), null);
});
test('finds a real process', { timeout: 40000, skip: process.platform !== 'win32' && 'needs a terminal' }, async (t) => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'am-agents-'));
  const script = path.join(dir, 'my-agent.js');
  fs.writeFileSync(script, 'setTimeout(() => {}, 35000)');
  const sh = spawn('cmd.exe', ['/c', process.execPath, script], { windowsHide: true, stdio: 'ignore' });
  const seen = await new Promise((resolve) => { const w = watchAgents({ agents: () => [{ id: 'own-my-agent', name: 'my-agent', bin: 'my-agent' }], onChange: () => { const s = w.sessions().find((x) => x.agent.id === 'own-my-agent'); if (s) { w.stop(); resolve(s); } } }); t.after(() => w.stop()); });
  assert.equal(seen.state.kind, 'running');
  assert.ok(Math.abs(Date.now() - seen.startedAt) < 30000);
  process.kill(seen.pid); sh.kill();
  fs.rmSync(dir, { recursive: true, force: true });
});
