'use strict';
const test = require('node:test'), assert = require('node:assert');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { History } = require('../src/history');

test('lists every session, newest first, and keeps deleted ones', async (t) => {
  const claudeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'am-history-'));
  t.after(() => fs.rmSync(claudeDir, { recursive: true, force: true }));
  const dir = path.join(claudeDir, 'projects', 'shop');
  fs.mkdirSync(dir, { recursive: true });
  const id = (i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
  for (let i = 0; i < 60; i++) {
    const timestamp = new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString();
    fs.writeFileSync(path.join(dir, id(i) + '.jsonl'), [
      { type: 'user', timestamp, cwd: '/code/shop', uuid: id(i), message: { content: `Task ${i}` } },
      { type: 'custom-title', customTitle: `Session ${i}` },
    ].map((x) => JSON.stringify(x)).join('\n') + '\n');
  }
  const opts = { claudeDir, cachePath: path.join(claudeDir, 'cache.json') };
  const history = new History(opts);
  const expected = Array.from({ length: 60 }, (_, i) => `Session ${59 - i}`);
  const listed = async (h) => (await h.refresh()).sessions.map((s) => s.title);
  assert.deepEqual(await listed(history), expected);

  fs.unlinkSync(path.join(dir, id(0) + '.jsonl'));   // as Claude Code does after 30 days
  assert.deepEqual(await listed(history), expected);
  assert.deepEqual(await listed(new History(opts)), expected, 'after a restart');
});
