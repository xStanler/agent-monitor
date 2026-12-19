'use strict';
const test = require('node:test'), assert = require('node:assert');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'am-subs-'));
process.env.CLAUDE_CONFIG_DIR = dir;
const { Collector } = require('../src/collector');
const { workflow } = require('./workflow');
globalThis.window = {}; globalThis.document = { addEventListener() { } };
require('../src/ui-common');
const { subTree } = globalThis.window.UI;
const Accent = require('../src/accent');
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

const w = workflow(dir);
const read = async () => { const s = (await new Collector().tick({ contextLimit: 200000 })).sessions[0]; return { s, by: Object.fromEntries(s.subagents.map((a) => [a.id, a])) }; };
const treeOf = (s) => { const t = subTree(s.subagents.filter((a) => a.running), s.subagents); return Object.fromEntries(t.map((x) => [x.a.id, `${x.depth} ${x.parent || '-'}`])); };

test('nested subagents hang on the one that started them', async () => {
  const { s, by } = await read();
  assert.deepEqual(treeOf(s), { back: '1 -', db: '2 back', api: '2 back', auth: '2 back', docs: '3 auth', front: '1 -', css: '2 front', loop: '1 -', check: '2 loop', left: '1 -' });
  assert.equal(by.gone.running, false);
});
test('a subagent waiting for its own keeps running', async () => {
  const { by } = await read();
  assert.deepEqual([by.back.waitsFor, by.auth.waitsFor, by.front.waitsFor, by.db.waitsFor], [3, 1, 1, 0]);
  assert.equal(by.front.activity, null);
  assert.equal(by.loop.activity.name, 'Edit');         // works itself, although its checker runs too
});
test('a loop brings a finished subagent back, and counts the rounds', async () => {
  let { by } = await read();
  assert.deepEqual([by.loop.running, by.loop.rounds, by.check.running, by.check.rounds, by.db.rounds], [true, 3, true, 2, 1]);
  w.finish('check', 0); w.finish('loop', 0);
  ({ by } = await read());
  assert.deepEqual([by.loop.running, by.check.running, by.loop.rounds], [false, false, 3]);
});
test('a message during work is not a new round', async () => {
  w.wake('db', 0, 'One more thing'); 
  assert.equal((await read()).by.db.rounds, 1);
});
test('broken and circular parents end at the agent', () => {
  const a = (id, parentId) => ({ id, parentId });
  const t = subTree([a('x', 'y'), a('y', 'x'), a('self', 'self'), a('lost', 'nobody'), a('kid', 'x')]);
  assert.equal(t.length, 5);
  assert.deepEqual(t.filter((n) => n.depth === 1).map((n) => n.a.id).sort(), ['kid', 'lost', 'self', 'x', 'y']);
});
test('every accent color can be read, and nonsense falls back to orange', () => {
  const card = [0x19, 0x19, 0x1b];
  for (const v of [...Object.keys(Accent.NAMED), '#000000', '#0000ff', '#ffffff', '#7a0019', '#767676']) {
    const { accent, hover, ink } = Accent.resolve(v);
    assert.ok(Accent.contrast(accent, card) >= 4.5, v);
    assert.ok(Accent.contrast(accent, ink) >= 4.5 && Accent.contrast(hover, ink) >= 4.5, v + ' button');
  }
  for (const v of [undefined, null, 'red;', '#12', 'javascript:x']) assert.deepEqual(Accent.resolve(v), Accent.resolve('orange'));
});
