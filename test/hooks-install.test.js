'use strict';
// Unit tests for src/hooks-install.js. Everything happens in temp folders, never in the real ~/.claude.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { create, isOursCommand } = require('../src/hooks-install');

const REAL_CLAUDE = path.join(os.homedir(), '.claude');
const SRC_HOOKS = path.join(__dirname, '..', 'hooks');

function setup(opts = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'am-hooks-'));
  const configDir = path.join(root, 'config dir');   // a space on purpose
  fs.mkdirSync(configDir, { recursive: true });
  assert.notEqual(path.resolve(configDir), path.resolve(REAL_CLAUDE));
  const hi = create({ configDir, env: {}, platform: process.platform, hasNode: true, hasGitBash: true, appExe: path.join(root, 'App Dir', 'Agent Monitor.exe'), ...opts });
  const file = path.join(configDir, 'settings.json');
  return {
    root, configDir, hi, file,
    write: (o, raw) => fs.writeFileSync(file, raw ?? JSON.stringify(o, null, 2) + '\n'),
    read: () => JSON.parse(fs.readFileSync(file, 'utf8')),
    text: () => fs.readFileSync(file, 'utf8'),
    backups: () => fs.readdirSync(configDir).filter((f) => f.includes('.bak-agent-monitor-')),
    done: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}

const USER = {
  theme: 'dark',
  model: 'opus',
  permissions: { allow: ['Bash(ls)'], deny: [] },
  hooks: {
    PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo pre' }] }],
    PermissionRequest: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo theirs', timeout: 5 }] }],
  },
  env: { A: '1' },
};

test('status on a missing settings.json is none/none and creates nothing', (t) => {
  const s = setup(); t.after(s.done);
  const st = s.hi.status();
  assert.equal(st.statusLine, 'none'); assert.equal(st.permission, 'none'); assert.equal(st.error, undefined);
  assert.equal(fs.existsSync(s.file), false);
});

test('install into a fresh config creates settings and copies scripts to <config>/agent-dock/hooks', (t) => {
  const s = setup(); t.after(s.done);
  const r = s.hi.install({ statusLine: true, permission: true });
  assert.equal(r.ok, true);
  assert.equal(r.statusLine, 'installed'); assert.equal(r.permission, 'installed');
  for (const n of ['statusline.js', 'permission-request.js']) {
    assert.deepEqual(fs.readFileSync(path.join(s.configDir, 'agent-dock', 'hooks', n)), fs.readFileSync(path.join(SRC_HOOKS, n)));
  }
  const j = s.read();
  assert.equal(j.statusLine.type, 'command');
  assert.match(j.statusLine.command, /^node ".*config dir\/agent-dock\/hooks\/statusline\.js"$/);
  assert.equal(j.hooks.PermissionRequest.length, 1);
  assert.equal(j.hooks.PermissionRequest[0].matcher, '');
  assert.equal(j.hooks.PermissionRequest[0].hooks[0].timeout, 120);
  assert.match(j.hooks.PermissionRequest[0].hooks[0].command, /permission-request\.js"$/);
  assert.deepEqual({ ...s.hi.status() }, { statusLine: 'ours', permission: 'ours', scripts: true });
  assert.equal(s.backups().length, 0, 'no backup when there was no file');
});

test('other settings and other hooks are preserved, in the same order', (t) => {
  const s = setup(); t.after(s.done);
  s.write(USER);
  const before = s.read();
  s.hi.install({ statusLine: true, permission: true });
  const after = s.read();
  assert.deepEqual(Object.keys(after).slice(0, Object.keys(before).length), Object.keys(before));
  assert.deepEqual(after.hooks.PreToolUse, USER.hooks.PreToolUse);
  assert.deepEqual(after.hooks.PermissionRequest[0], USER.hooks.PermissionRequest[0]);
  assert.equal(after.hooks.PermissionRequest.length, 2);
  assert.deepEqual(Object.keys(after.hooks), ['PreToolUse', 'PermissionRequest']);
  for (const k of ['theme', 'model', 'permissions', 'env']) assert.deepEqual(after[k], USER[k]);
});

test('formatting is kept: tab indent, CRLF and BOM survive', (t) => {
  const s = setup(); t.after(s.done);
  s.write(null, '\uFEFF' + JSON.stringify({ theme: 'x' }, null, '\t').replace(/\n/g, '\r\n') + '\r\n');
  s.hi.install({ statusLine: true });
  const t1 = s.text();
  assert.equal(t1.charCodeAt(0), 0xFEFF);
  assert.match(t1, /\r\n\t"theme"/);
  assert.ok(t1.endsWith('}\r\n'));
});

test('unparseable settings.json: nothing changes, error returned, no scripts copied, no backup', (t) => {
  const s = setup(); t.after(s.done);
  const bad = '{ "theme": "dark", // comment\n  oops }';
  s.write(null, bad);
  for (const r of [s.hi.install({ statusLine: true, permission: true }), s.hi.uninstall(), s.hi.refresh()]) {
    assert.equal(r.ok, false); assert.match(r.error, /valid JSON/);
  }
  assert.ok(s.hi.status().error);
  assert.equal(s.text(), bad);
  assert.equal(s.backups().length, 0);
  assert.equal(fs.existsSync(path.join(s.configDir, 'agent-dock')), false);
});

test('a JSON array or scalar at the top level is refused too', (t) => {
  const s = setup(); t.after(s.done);
  s.write(null, '[1,2]');
  assert.equal(s.hi.install({ statusLine: true }).ok, false);
  assert.equal(s.text(), '[1,2]');
});

test('every change makes a timestamped backup holding the previous content', (t) => {
  const s = setup(); t.after(s.done);
  s.write(USER);
  const orig = s.text();
  const r = s.hi.install({ statusLine: true });
  assert.equal(s.backups().length, 1);
  assert.match(s.backups()[0], /^settings\.json\.bak-agent-monitor-\d{4}-\d\d-\d\dT/);
  assert.equal(fs.readFileSync(r.backup, 'utf8'), orig);
  const mid = s.text();
  const r2 = s.hi.uninstall();
  assert.equal(s.backups().length, 2);
  assert.equal(fs.readFileSync(r2.backup, 'utf8'), mid);
});

test('idempotent: second install changes nothing, makes no backup', (t) => {
  const s = setup(); t.after(s.done);
  s.write(USER);
  s.hi.install({ statusLine: true, permission: true });
  const t1 = s.text();
  const n = s.backups().length;
  const r = s.hi.install({ statusLine: true, permission: true });
  assert.equal(r.statusLine, 'unchanged'); assert.equal(r.permission, 'unchanged');
  assert.equal(s.text(), t1);
  assert.equal(s.backups().length, n);
  assert.equal(s.read().hooks.PermissionRequest.length, 2);
});

test("someone else's statusLine is not overwritten without force", (t) => {
  const s = setup(); t.after(s.done);
  s.write({ statusLine: { type: 'command', command: 'my-line.sh', padding: 1 } });
  assert.equal(s.hi.status().statusLine, 'other');
  const r = s.hi.install({ statusLine: true, permission: true });
  assert.equal(r.statusLine, 'skipped-other');
  assert.equal(r.permission, 'installed');
  assert.equal(s.read().statusLine.command, 'my-line.sh');
  const f = s.hi.install({ statusLine: true, force: true });
  assert.equal(f.statusLine, 'updated');
  assert.match(s.read().statusLine.command, /statusline\.js"$/);
  assert.equal(s.hi.status().statusLine, 'ours');
});

test('dev-style entries in any folder count as ours and are updated in place', (t) => {
  const s = setup(); t.after(s.done);
  s.write({
    a: 1,
    statusLine: { type: 'command', command: 'node "D:/code/agent-dock/hooks/statusline.js"', padding: 2 },
    hooks: {
      PermissionRequest: [
        { matcher: 'Bash', hooks: [{ type: 'command', command: 'echo theirs' }] },
        { matcher: '', hooks: [{ type: 'command', command: 'node "C:\\x\\agent-dock\\hooks\\permission-request.js"', timeout: 90 }] },
      ],
    },
    z: 2,
  });
  assert.deepEqual(s.hi.status(), { statusLine: 'ours', permission: 'ours', scripts: false });
  s.hi.install({ statusLine: true, permission: true });
  const j = s.read();
  assert.deepEqual(Object.keys(j), ['a', 'statusLine', 'hooks', 'z']);
  assert.equal(j.statusLine.padding, 2, 'extra statusLine fields are kept');
  assert.match(j.statusLine.command, /config dir\/agent-dock\/hooks\/statusline\.js/);
  assert.equal(j.hooks.PermissionRequest.length, 2, 'updated, not duplicated');
  assert.equal(j.hooks.PermissionRequest[0].hooks[0].command, 'echo theirs');
  assert.match(j.hooks.PermissionRequest[1].hooks[0].command, /config dir\/agent-dock\/hooks\/permission-request\.js/);
  assert.equal(j.hooks.PermissionRequest[1].hooks[0].timeout, 90, 'their timeout kept');
});

test('isOursCommand matches only the two script names under agent-dock/hooks', () => {
  assert.equal(isOursCommand('node "/a/agent-dock/hooks/statusline.js"'), true);
  assert.equal(isOursCommand('node C:\\a\\agent-dock\\hooks\\permission-request.js'), true);
  assert.equal(isOursCommand('node /a/hooks/statusline.js'), false);
  assert.equal(isOursCommand('node /a/agent-dock/hooks/other.js'), false);
  assert.equal(isOursCommand(undefined), false);
});

test('uninstall removes only ours and keeps theirs; empties are cleaned up', (t) => {
  const s = setup(); t.after(s.done);
  s.write(USER);
  s.hi.install({ statusLine: true, permission: true });
  const r = s.hi.uninstall();
  assert.equal(r.statusLine, 'removed'); assert.equal(r.permission, 'removed');
  assert.deepEqual(s.read(), USER);
  assert.equal(fs.existsSync(path.join(s.hi.hooksDir, 'statusline.js')), false);

  const s2 = setup(); t.after(s2.done);
  s2.hi.install({ statusLine: true, permission: true });
  s2.hi.uninstall();
  assert.deepEqual(s2.read(), {});
});

test('uninstall leaves a foreign statusLine alone and is idempotent', (t) => {
  const s = setup(); t.after(s.done);
  s.write({ statusLine: { type: 'command', command: 'mine.sh' } });
  const t1 = s.text();
  const r = s.hi.uninstall();
  assert.equal(r.statusLine, 'unchanged'); assert.equal(r.permission, 'unchanged');
  assert.equal(s.text(), t1);
  assert.equal(s.backups().length, 0);
});

test('uninstall keeps a group that also holds someone else\'s hook', (t) => {
  const s = setup(); t.after(s.done);
  s.write({ hooks: { PermissionRequest: [{ matcher: '', hooks: [
    { type: 'command', command: 'echo mine' },
    { type: 'command', command: 'node "/q/agent-dock/hooks/permission-request.js"' },
  ] }] } });
  s.hi.uninstall();
  assert.deepEqual(s.read(), { hooks: { PermissionRequest: [{ matcher: '', hooks: [{ type: 'command', command: 'echo mine' }] }] } });
});

test('refresh: updates scripts and commands of connected parts only, never connects anything new', (t) => {
  const s = setup(); t.after(s.done);
  s.write(USER);
  let r = s.hi.refresh();
  assert.equal(r.statusLine, 'unchanged');
  assert.deepEqual(s.read(), USER);
  assert.equal(fs.existsSync(s.hi.hooksDir), false);

  s.hi.install({ statusLine: true, permission: true });
  // simulate an old copy of the script and a command from before the app moved
  fs.writeFileSync(path.join(s.hi.hooksDir, 'statusline.js'), '// old');
  const j = s.read();
  j.statusLine.command = 'node "/old/place/agent-dock/hooks/statusline.js"';
  s.write(j);
  r = s.hi.refresh();
  assert.equal(r.ok, true); assert.equal(r.scriptsChanged, true); assert.equal(r.statusLine, 'updated');
  assert.deepEqual(fs.readFileSync(path.join(s.hi.hooksDir, 'statusline.js')), fs.readFileSync(path.join(SRC_HOOKS, 'statusline.js')));
  assert.match(s.read().statusLine.command, /config dir\/agent-dock/);
  assert.equal(s.hi.refresh().statusLine, 'unchanged');
});

test('refresh with only statusLine connected does not add the permission hook', (t) => {
  const s = setup(); t.after(s.done);
  s.hi.install({ statusLine: true });
  s.hi.refresh();
  assert.equal(s.hi.status().permission, 'none');
});

test('atomic write follows a symlinked settings.json instead of replacing it', (t) => {
  const s = setup(); t.after(s.done);
  const real = path.join(s.root, 'dotfiles', 'settings.json');
  fs.mkdirSync(path.dirname(real), { recursive: true });
  fs.writeFileSync(real, JSON.stringify(USER, null, 2) + '\n');
  try { fs.symlinkSync(real, s.file); } catch (e) { return t.skip('symlinks not permitted here: ' + e.code); }
  s.hi.install({ statusLine: true });
  assert.equal(fs.lstatSync(s.file).isSymbolicLink(), true);
  assert.equal(JSON.parse(fs.readFileSync(real, 'utf8')).statusLine.type, 'command');
  assert.equal(fs.readdirSync(path.dirname(real)).some((f) => f.endsWith('.tmp')), false, 'no temp file left');
  assert.ok(fs.readdirSync(path.dirname(real)).some((f) => f.includes('.bak-agent-monitor-')), 'backup next to the real file');
});

test('no temp files are left behind after changes', (t) => {
  const s = setup(); t.after(s.done);
  s.write(USER);
  s.hi.install({ statusLine: true, permission: true });
  assert.deepEqual(fs.readdirSync(s.configDir).filter((f) => f.endsWith('.tmp')), []);
  assert.deepEqual(fs.readdirSync(s.hi.hooksDir).filter((f) => f.endsWith('.tmp')), []);
});

test('old backups are pruned to the newest few', (t) => {
  const s = setup(); t.after(s.done);
  s.write(USER);
  for (let i = 0; i < 14; i++) { s.hi.install({ statusLine: true }); s.hi.uninstall(); }
  assert.ok(s.backups().length <= 10);
});

// ---- command forms ----
test('command form: node on PATH uses node with a double-quoted forward-slash path (spaces ok)', (t) => {
  const s = setup({ hasNode: true }); t.after(s.done);
  const c = s.hi.commandFor('statusLine');
  assert.match(c, /^node "[^\\]*config dir\/agent-dock\/hooks\/statusline\.js"$/);
});

test('command form: without node, bash shells run the app executable as node via ELECTRON_RUN_AS_NODE', (t) => {
  const s = setup({ hasNode: false, hasGitBash: true, platform: 'linux', appExe: '/opt/Agent Monitor/agent-monitor' }); t.after(s.done);
  const c = s.hi.commandFor('permission');
  assert.match(c, /^ELECTRON_RUN_AS_NODE=1 "\/opt\/Agent Monitor\/agent-monitor" ".*permission-request\.js"$/);
});

test('command form: Windows without Git Bash uses PowerShell syntax (call operator, $env:)', (t) => {
  const s = setup({ hasNode: false, hasGitBash: false, platform: 'win32', appExe: 'C:\\Users\\me\\AppData\\Local\\Programs\\Agent Monitor\\Agent Monitor.exe' }); t.after(s.done);
  const c = s.hi.commandFor('statusLine');
  assert.match(c, /^\$env:ELECTRON_RUN_AS_NODE=1; & "C:\/Users\/me\/AppData\/Local\/Programs\/Agent Monitor\/Agent Monitor\.exe" ".*statusline\.js"$/);
  assert.ok(isOursCommand(c), 'still recognised as ours');
});

test('command form: AppImage uses the APPIMAGE file, not the changing mount path', (t) => {
  const s = setup({ hasNode: false, platform: 'linux', appExe: undefined, env: { APPIMAGE: '/home/u/Apps/AgentMonitor.AppImage' } }); t.after(s.done);
  assert.match(s.hi.commandFor('statusLine'), /"\/home\/u\/Apps\/AgentMonitor\.AppImage"/);
});

test('command form: shell metacharacters in a path are escaped for sh', (t) => {
  const s = setup({ hasNode: false, platform: 'linux', appExe: '/opt/a$b/`x`/app' }); t.after(s.done);
  assert.match(s.hi.commandFor('statusLine'), /"\/opt\/a\\\$b\/\\`x\\`\/app"/);
});

test('install writes the command form the environment calls for, and refresh follows a changed form', (t) => {
  const s = setup({ hasNode: false, platform: 'linux', appExe: '/opt/am/agent-monitor' }); t.after(s.done);
  s.hi.install({ statusLine: true });
  assert.match(s.read().statusLine.command, /^ELECTRON_RUN_AS_NODE=1 /);
  const s2 = create({ configDir: s.configDir, env: {}, platform: 'linux', hasNode: true, hasGitBash: true });
  const r = s2.refresh();
  assert.equal(r.statusLine, 'updated');
  assert.match(s.read().statusLine.command, /^node "/);
});

test('installed hook scripts actually run: statusline.js prints and saves limits in the temp config', (t) => {
  const s = setup(); t.after(s.done);
  s.hi.install({ statusLine: true, permission: true });
  const { spawnSync } = require('child_process');
  const r = spawnSync(process.execPath, [path.join(s.hi.hooksDir, 'statusline.js')], {
    input: JSON.stringify({ session_id: 'abc', model: { id: 'claude-opus-5-5' }, context_window: { used_percentage: 42 } }),
    env: { ...process.env, CLAUDE_CONFIG_DIR: s.configDir }, encoding: 'utf8',
  });
  assert.equal(r.status, 0);
  assert.match(r.stdout, /Opus 5\.5 · ctx 42%/);
  assert.ok(fs.existsSync(path.join(s.configDir, 'agent-dock', 'statusline', 'abc.json')));
  // with no app running, the permission hook steps aside silently
  const p = spawnSync(process.execPath, [path.join(s.hi.hooksDir, 'permission-request.js')], {
    input: '{"tool_name":"Bash"}', env: { ...process.env, CLAUDE_CONFIG_DIR: s.configDir }, encoding: 'utf8',
  });
  assert.equal(p.status, 0); assert.equal(p.stdout, '');
});

test('chain: ours reads the limits and prints their line; Disconnect puts theirs back', { skip: process.platform === 'win32' }, (t) => {
  const s = setup({ hasNode: false, appExe: process.execPath }); t.after(s.done);
  const theirs = { type: 'command', command: 'printf "mine:"; cat', padding: 1 };
  s.write({ statusLine: theirs });
  assert.equal(s.hi.status().chainable, true);
  assert.equal(s.hi.install({ statusLine: true, chain: true }).statusLine, 'updated');
  s.hi.install({ statusLine: true, chain: true });   // again: must not save ours as theirs
  s.hi.refresh();
  assert.equal(s.read().statusLine.padding, 1);
  const input = JSON.stringify({ rate_limits: { five_hour: { used_percentage: 12 } } });
  const r = require('child_process').spawnSync('/bin/sh', ['-c', s.read().statusLine.command], {
    input, env: { ...process.env, CLAUDE_CONFIG_DIR: s.configDir }, encoding: 'utf8',
  });
  assert.equal(r.stdout, 'mine:' + input);
  assert.equal(JSON.parse(fs.readFileSync(path.join(s.configDir, 'agent-dock', 'limits.json'), 'utf8')).fiveHour.pct, 12);
  assert.equal(s.hi.uninstall().statusLine, 'restored');
  assert.deepEqual(s.read(), { statusLine: theirs });
});
