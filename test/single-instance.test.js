'use strict';
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const si = require('../src/single-instance');

const fake = (name, userData) => {
  const paths = { appData: '/data', userData }; let n = name, lock = true;
  return { getPath: (k) => paths[k], setPath: (k, v) => { paths[k] = v; }, getName: () => n, setName: (v) => { n = v; },
    requestSingleInstanceLock: () => lock, paths, name: () => n };
};

test('a launch that Electron calls "Electron" shares the Agent Monitor lock folder', () => {
  const a = fake('Electron', path.resolve('/data', 'Electron'));
  assert.ok(si.acquire(a));
  assert.strictEqual(a.paths.userData, path.join('/data', 'Agent Monitor'));
  assert.strictEqual(a.name(), 'Agent Monitor');
});

test('a normal launch keeps its folder', () => {
  const a = fake('Agent Monitor', path.resolve('/data', 'Agent Monitor'));
  si.acquire(a);
  assert.strictEqual(a.paths.userData, path.join('/data', 'Agent Monitor'));
});

test('an isolated userData set beforehand is kept', () => {
  const a = fake('Electron', '/tmp/isolated');
  si.acquire(a);
  assert.strictEqual(a.paths.userData, '/tmp/isolated');
});

test('acquire reports a held lock', () => {
  const a = fake('Agent Monitor', path.resolve('/data', 'Agent Monitor'));
  a.requestSingleInstanceLock = () => false;
  assert.strictEqual(si.acquire(a), false);
});

test('a second copy started at login does not raise the window', () => {
  assert.strictEqual(si.wantsWindow(['x', '--startup']), false);
  assert.strictEqual(si.wantsWindow(['x']), true);
});
