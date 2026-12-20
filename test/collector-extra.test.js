'use strict';
// Background sessions handed to the collector by remote.js: added once, never next to the same live session.
const test = require('node:test'), assert = require('node:assert');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'am-extra-'));
process.env.CLAUDE_CONFIG_DIR = dir;
const { Collector } = require('../src/collector');
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

test('a background session is listed once, and not when the same session runs live', async () => {
  fs.mkdirSync(path.join(dir, 'sessions'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'sessions', `${process.pid}.json`),
    JSON.stringify({ pid: process.pid, sessionId: 'live1', cwd: dir, startedAt: Date.now() }));
  const now = Date.now();
  const extra = [
    { sessionId: 'live1', jobId: 'job0live', cwd: dir, kind: 'background', status: 'busy', startedAt: now, updatedAt: now },
    { sessionId: 'bg1', jobId: 'job1a2b3', cwd: dir, name: 'Background job', kind: 'background', status: 'busy', startedAt: now, updatedAt: now },
  ];
  const { sessions } = await new Collector().tick({ contextLimit: 200000 }, extra);
  const ids = sessions.map((s) => s.id).sort();
  assert.deepStrictEqual(ids, ['bg1', 'live1']);
  const bg = sessions.find((s) => s.id === 'bg1');
  assert.deepStrictEqual([bg.jobId, bg.place, bg.pid], ['job1a2b3', 'Background', 0]);
  assert.strictEqual(sessions.find((s) => s.id === 'live1').jobId, undefined);
});
