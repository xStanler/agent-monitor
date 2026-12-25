'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { projectOf, assignLeads } = require('../src/project');

test('a folder and a worktree of the same repository are one project', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'am-project-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const main = path.join(root, 'repo');
  const tree = path.join(root, 'elsewhere', 'tree');
  fs.mkdirSync(path.join(main, '.git', 'worktrees', 'tree'), { recursive: true });
  fs.mkdirSync(path.join(main, 'src'));
  fs.mkdirSync(tree, { recursive: true });
  fs.writeFileSync(path.join(tree, '.git'), `gitdir: ${path.join(main, '.git', 'worktrees', 'tree')}\n`);
  assert.equal(projectOf(path.join(main, 'src')), main);
  assert.equal(projectOf(tree), main);
  assert.equal(projectOf(null), null);
});

test('background sessions belong to the oldest session with a terminal in their repository', () => {
  const s = (id, extra) => ({ id, agent: { id: 'claude' }, project: '/p', kind: 'interactive', startedAt: 1, ...extra });
  const list = [s('later', { startedAt: 5 }), s('ceo'), s('art', { kind: 'bg', jobId: 'a' }),
    s('elsewhere', { kind: 'bg', jobId: 'b', project: '/q' })];
  assignLeads(list);
  assert.deepEqual(list.map((x) => x.lead), [null, null, 'ceo', null]);
});
