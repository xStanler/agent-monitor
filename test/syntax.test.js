'use strict';
const test = require('node:test'), assert = require('node:assert'), fs = require('fs'), path = require('path');
const { spawnSync } = require('child_process');
const root = path.join(__dirname, '..');

for (const dir of ['src', 'src/platform', 'hooks', 'tools']) {
  for (const f of fs.readdirSync(path.join(root, dir)).filter((x) => /\.m?js$/.test(x))) {
    test(`${dir}/${f} parses`, () => {
      const r = spawnSync(process.execPath, ['--check', path.join(root, dir, f)], { encoding: 'utf8' });
      assert.equal(r.status, 0, r.stderr);
    });
  }
}
test('stylesheets have matching braces', () => {
  for (const f of fs.readdirSync(path.join(root, 'src')).filter((x) => x.endsWith('.css'))) {
    let depth = 0;
    for (const c of fs.readFileSync(path.join(root, 'src', f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')) {
      if (c === '{') depth++; else if (c === '}') depth--;
      assert.ok(depth >= 0 && depth <= 2, `${f}: unexpected nesting`);
    }
    assert.equal(depth, 0, f);
  }
});
