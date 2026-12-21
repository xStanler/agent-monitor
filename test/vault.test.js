'use strict';
const test = require('node:test'), assert = require('node:assert');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'am-vault-'));
process.env.CLAUDE_CONFIG_DIR = path.join(tmp, 'claude');
const { Collector } = require('../src/collector');
const { Vault, findVault } = require('../src/vault');
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const root = path.join(tmp, 'My Vault'), repo = path.join(tmp, 'code', 'shop');
const put = (rel, text) => { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
put('Home.md', '# Home\n- [[Projects/shop/Overview|shop]]\n- [[Knowledge/sqlite-locks]]\n');
put('AGENTS.md', '# Rules [[Projects/shop/Overview]]\n');
put('Templates/Lesson.md', '# {{title}}\n');
put('.obsidian/x.md', '# no\n');
put('Projects/shop/Overview.md', `---\ntype: project\nproject: shop\nrepo: ${repo.replace(/\\/g, '/')}\nstatus: active\n---\n\n# shop\n\nSee [[Projects/shop/Decisions|Decisions]].\n`);
put('Projects/shop/Decisions.md', '---\ntype: decision\nproject: shop\n---\n\n# shop decisions\n\n## 2026-12-21 — Use SQLite\n\n- **Because:** one file. [[Knowledge/sqlite-locks|locks]]\n\n## 2026-12-19 — No framework\n\n- **Because:** small.\n');
put('Projects/shop/Log.md', '\uFEFF---\r\ntype: session\r\nproject: shop\r\n---\r\n\r\n# shop log\r\n\r\n## 2026-12-21 — Claude: checkout\r\n- Done: pay\r\n\r\n## 2026-12-18 — Claude: start\r\n- Done: repo `[[Not/A/Link]]`\r\n');
put('Projects/blog/Overview.md', '---\ntype: project\nproject: blog\nrepo: "/nowhere/blog"\n---\n# blog\n');
put('Knowledge/sqlite-locks.md', '---\ntype: lesson\nproject: global\n---\n# SQLite locks on Windows\n');
put('Knowledge/quotes.md', '---\ntype: lesson\nproject: global\n---\n# Quotes in PowerShell\nSeen in [[Projects/shop/Overview]]\n');
put('Knowledge/lonely.md', '# Lonely\n');

const titles = (g) => g.nodes.map((n) => `${n.kind} ${n.title}`).sort();
const linked = (g) => { const t = new Map(g.nodes.map((n) => [n.id, n.title])); return g.links.map((l) => l.map((x) => t.get(x)).sort().join(' + ')).sort(); };

test('finds the vault: Settings, then the start-up hook, then Obsidian', () => {
  const claudeDir = path.join(tmp, 'c'), config = path.join(tmp, 'obsidian.json'); fs.mkdirSync(claudeDir);
  const find = (o) => findVault({ claudeDir, env: {}, config, ...o });
  assert.equal(find(), null);
  fs.writeFileSync(config, '\uFEFF' + JSON.stringify({ vaults: { a: { path: tmp, ts: 9 }, b: { path: root, ts: 1 } } }));
  assert.equal(find(), root);
  const other = path.join(tmp, 'Other'); fs.mkdirSync(other);
  for (const q of [other, other.replace(/\\/g, '/')]) {
    fs.writeFileSync(path.join(claudeDir, 'settings.json'), JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command: `node "${q}/_scripts/vault-context.mjs"` }] }] } }, null, 2));
    assert.equal(path.resolve(find()), other);
  }
  assert.equal(find({ chosen: root }), root);
  assert.equal(find({ chosen: path.join(tmp, 'gone') }), null);
});
test('the whole vault: one node per note, without rules and templates', async () => {
  const v = await new Vault().load(root), g = v.graph({ few: 0 });
  assert.deepEqual(titles(g), ['home Home', 'lesson Lonely', 'lesson Quotes in PowerShell', 'lesson SQLite locks on Windows', 'project blog', 'project shop']);
  assert.deepEqual(linked(g), ['Home + SQLite locks on Windows', 'Home + shop', 'Quotes in PowerShell + shop', 'SQLite locks on Windows + shop']);
});
test('a small vault shows its entries among all projects', async () => {
  const v = await new Vault().load(root), t = titles(v.graph());
  assert.equal(t.length, 10);
  assert.ok(t.includes('decision Use SQLite'));
});
test('one project: its entries, and notes linked from or to it', async () => {
  const v = await new Vault().load(root), g = v.graph({ project: 'shop' });
  assert.deepEqual(titles(g), ['decision No framework', 'decision Use SQLite', 'lesson Quotes in PowerShell', 'lesson SQLite locks on Windows', 'log Claude: checkout', 'log Claude: start', 'project shop']);
  assert.ok(linked(g).includes('SQLite locks on Windows + Use SQLite'));
  assert.equal(v.text('Projects/shop/Decisions.md#0').date, '2026-12-21');
  assert.match(v.text('Projects/shop/Decisions.md#0').text, /one file/);
  assert.equal(v.text('../secret.md'), null);
});
test('a folder belongs to the project that covers it', async () => {
  const v = await new Vault().load(root);
  assert.equal(v.projectFor(path.join(repo, 'src')), 'shop');
  assert.equal(v.projectFor(repo + '-old'), null);
  assert.equal(v.projectFor(''), null);
});
test('shows what a session was given, read and changed', async () => {
  const sid = '11111111-2222-4333-8444-666666666666', dir = path.join(process.env.CLAUDE_CONFIG_DIR, 'projects', 'p'); fs.mkdirSync(dir, { recursive: true });
  const call = (name, input) => ({ type: 'assistant', timestamp: new Date().toISOString(), message: { id: 'x' + Math.random(), content: [{ type: 'tool_use', id: 't' + Math.random(), name, input }] } });
  const p = (r) => path.join(root, r);
  fs.writeFileSync(path.join(dir, sid + '.jsonl'), [
    { type: 'attachment', attachment: { type: 'hook_success', content: `# Agent memory vault: ${root.replace(/\\/g, '/')}\n## Current project: shop\n\n## Latest log entries\n## 2026-12-21 — Claude: checkout\n- Done` } },
    call('Bash', { command: `cat "${p('Knowledge/quotes.md').replace(/\\/g, '/')}"` }),
    call('Bash', { command: 'cat Knowledge/lonely.md' }),       // some other folder's file
    call('Edit', { file_path: p('Projects/shop/Decisions.md'), old_string: 'x', new_string: '## 2026-12-21 — Use SQLite\n\n- **Because:** one file.' }),
    call('Read', { file_path: p('Knowledge/sqlite-locks.md') }), call('Write', { file_path: p('Knowledge/sqlite-locks.md'), content: '# SQLite locks' }),
    call('Read', { file_path: path.join(repo, 'README.md') }),
  ].map((x) => JSON.stringify(x)).join('\n') + '\n');
  const c = new Collector(); await c.tick({});
  const v = await new Vault().load(root), used = v.usedBy(c.touched(sid));
  assert.deepEqual(Object.fromEntries([...used].sort()), { 'Home.md': 'read', 'Knowledge/quotes.md': 'read', 'Knowledge/sqlite-locks.md': 'changed', 'Projects/shop/Decisions.md#0': 'changed', 'Projects/shop/Log.md#0': 'read', 'Projects/shop/Overview.md': 'read' });
  assert.equal(c.touched('nope'), null);
});
