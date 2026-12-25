'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { sharesFolder } = require('../src/platform/send');

test('a background session in the same folder does not make the terminal ambiguous', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'am-share-'));
  const write = (pid, o) => fs.writeFileSync(path.join(dir, `${pid}.json`), JSON.stringify({ cwd: '/w', ...o }));
  try {
    write(1, {});
    write(process.pid, { jobId: 'job1a2b3' });
    assert.strictEqual(sharesFolder(path.join(dir, '1.json'), '/w'), false);
    write(process.ppid, {});
    assert.strictEqual(sharesFolder(path.join(dir, '1.json'), '/w'), true);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
