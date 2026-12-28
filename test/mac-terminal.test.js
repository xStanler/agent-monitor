'use strict';
const test = require('node:test'), assert = require('node:assert');
const { pickTerminal } = require('../src/platform/mac');
const t = (id, name) => ({ id, name });

test('picks the Ghostty terminal of a session when several share its folder', () => {
  const claude = t('a', '◑ Fix the cart'), other = t('b', '✳ Write docs'), shell = t('c', 'npm start');
  assert.equal(pickTerminal([shell], 'Fix the cart'), shell, 'the only one, whatever its title');
  assert.equal(pickTerminal([shell, claude, other], 'Fix the cart'), claude, 'by name');
  assert.equal(pickTerminal([shell, claude], 'shop'), claude, 'the only one with Claude');
  assert.equal(pickTerminal([claude, other], 'shop'), null, 'two sessions, neither with this name');
  assert.equal(pickTerminal([claude, { ...claude, id: 'd' }], 'Fix the cart'), null, 'the same name twice');
  assert.equal(pickTerminal([], 'x'), null);
});
