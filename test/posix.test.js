'use strict';
// macOS and Linux: the real shells, tmux, X11 and, with TEST_TERMINALS=1, real terminal apps.
const test = require('node:test'), assert = require('node:assert'), fs = require('fs'), os = require('os'), path = require('path');
const { spawn, spawnSync, execFileSync } = require('child_process');
const posix = process.platform !== 'win32', mac = process.platform === 'darwin';
const { findBin } = require('../src/platform/common');
const { writeLauncher, buildCommand, listTerminals } = require('../src/platform/terminals');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'am-')));
async function until(fn, ms = 10000) { for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) { const v = fn(); if (v) return v; } return null; }

const PROMPTS = ['plain', 'say "hi" $HOME `x` $(id); rm \\ end', "it's two\nlines ż 🙂", '/review src/app', '-p --help', ''];
for (const shell of ['bash', 'zsh', 'fish']) {
  const exe = posix && findBin(shell);
  test(`the launcher passes prompts unchanged through ${shell}`, { skip: !exe && 'not installed' }, () => {
    const home = tmp(), bin = path.join(home, 'bin'), out = path.join(home, 'out'), cwd = path.join(home, "it's a $dir");
    fs.mkdirSync(bin); fs.mkdirSync(cwd); fs.mkdirSync(path.join(home, '.config/fish'), { recursive: true });
    fs.writeFileSync(path.join(bin, 'claude'), `#!${process.execPath}\nrequire('fs').writeFileSync(${JSON.stringify(out)}, JSON.stringify([process.cwd(), ...process.argv.slice(2)]))`, { mode: 0o755 });
    for (const rc of ['.bash_profile', '.bashrc', '.zshrc']) fs.writeFileSync(path.join(home, rc), `export PATH="${bin}:$PATH"\n`);
    fs.writeFileSync(path.join(home, '.config/fish/config.fish'), `set -gx PATH "${bin}" $PATH\n`);
    for (const p of PROMPTS) {
      fs.rmSync(out, { force: true });
      const l = writeLauncher(cwd, p, { exe, kind: shell === 'fish' ? 'fish' : 'sh' });
      const r = spawnSync('/bin/sh', [l], { input: 'exit\n', env: { ...process.env, HOME: home, XDG_CONFIG_HOME: path.join(home, '.config') }, encoding: 'utf8', timeout: 20000 });
      assert.ok(fs.existsSync(out), `claude did not run: ${r.stderr}`);
      const [dir, ...args] = JSON.parse(fs.readFileSync(out, 'utf8'));
      assert.equal(dir, cwd);
      assert.deepEqual(args, p ? [(p.startsWith('-') ? ' ' : '') + p] : []);
      assert.ok(!fs.existsSync(l) && !fs.existsSync(l.replace(/sh$/, 'prompt')), 'one-off files are deleted');
    }
  });
}

// Sends replies to a fake session and checks exactly what arrived, with Enter separate and last.
async function checkReplies(config, out, texts) {
  const dir = path.join(config, 'sessions');
  const f = await until(() => fs.existsSync(dir) && fs.readdirSync(dir).find((x) => x.endsWith('.json')), 25000);
  assert.ok(f, 'the fake session did not start');
  await sleep(1500);
  process.env.CLAUDE_CONFIG_DIR = config;
  const { sendInput } = require('../src/send-input');
  const pid = parseInt(f, 10);
  for (const t of texts) {
    fs.writeFileSync(out, '');
    const r = await sendInput({ pid, sessionId: 'test-session', text: t });
    assert.ok(r.ok, r.message);
    await sleep(700);
    const keys = fs.readFileSync(out, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    const typed = keys.join('').replace(/\x1b\[20[01]~/g, '').replace(/\r+$/, '').replace(/\r/g, '\n');
    assert.equal(typed, t);
    assert.equal(keys.at(-1), '\r', `Enter arrives on its own: ${JSON.stringify(keys)}`);
  }
  fs.writeFileSync(out, '');
  fs.writeFileSync(path.join(dir, f), fs.readFileSync(path.join(dir, f), 'utf8').replace('"idle"', '"busy"'));
  assert.equal((await sendInput({ pid, sessionId: 'test-session', text: 'no' })).ok, false);
  await sleep(500);
  assert.equal(fs.readFileSync(out, 'utf8'), '', 'nothing is typed into a busy session');
  return pid;
}
const fake = (home) => [process.execPath, path.join(__dirname, 'fake-claude.js'), path.join(home, 'cfg'), path.join(home, 'keys')];

test('replies reach a tmux pane', { skip: !(posix && findBin('tmux')) && 'no tmux' }, async () => {
  const home = tmp(), tmux = findBin('tmux');
  execFileSync(tmux, ['new-session', '-d', '-s', 'amtest', '-x', '100', '-y', '30', ...fake(home)]);
  try {
    const pid = await checkReplies(path.join(home, 'cfg'), path.join(home, 'keys'), ['hello $HOME; "x"', '-starts with a dash', 'żółw 🙂', 'two\nlines']);
    const r = await require('../src/focus-terminal').focusTerminal({ pid });
    assert.equal(r.method, 'tmux', JSON.stringify(r));
  } finally { spawnSync(tmux, ['kill-session', '-t', 'amtest']); }
});

test('reports the window in front', { skip: !(mac || process.env.DISPLAY) && 'no display' }, async () => {
  const seen = [];
  const w = require('../src/foreground').startForegroundWatch({ ownPid: process.pid, onChange: (s) => seen.push(s) });
  const x = !mac && spawn(findBin('xterm') || 'xterm', ['-geometry', '80x24+50+50'], { stdio: 'ignore' });
  if (x) x.on('error', () => {});
  const ok = await until(() => seen.find((s) => s.mon[2] > 0 && (mac || /xterm/i.test(s.cls))), 15000);
  w.stop(); if (x) x.kill();
  assert.ok(ok, JSON.stringify(seen));
});

// Real apps. They need a desktop and, on macOS, permission to script them.
const real = !!process.env.TEST_TERMINALS;
test('AppleScript compiles against each installed terminal', { skip: !(mac && real) && 'TEST_TERMINALS on macOS only' }, () => {
  const { SCRIPTS } = require('../src/platform/mac'), have = new Set(listTerminals().map((t) => t.id)), bad = [];
  for (const [id, list] of Object.entries(SCRIPTS)) {
    if (process.env.TEST_TERMINAL && id !== process.env.TEST_TERMINAL) continue;
    if (!have.has(id)) { bad.push(id + ' is not installed'); continue; }
    list.forEach((lines, i) => {
      const r = spawnSync('osacompile', ['-o', path.join(tmp(), 'x.scpt'), ...lines.flatMap((l) => ['-e', l])], { encoding: 'utf8' });
      if (r.status) bad.push(`${id} #${i}: ${r.stderr.trim()}`);
    });
  }
  assert.deepEqual(bad, []);
});
for (const id of mac ? ['terminal', 'iterm2', 'ghostty'] : ['xterm', 'ghostty', 'kitty']) {
  test(`opens, focuses and replies in ${id}`, { skip: !(posix && real) && 'TEST_TERMINALS only' }, async () => {
    assert.ok(listTerminals().some((t) => t.id === id), 'not installed');
    const home = tmp(), l = path.join(home, 'run.sh');
    fs.writeFileSync(l, `cd '${home}'\nexec ${fake(home).map((x) => `'${x}'`).join(' ')}\n`);
    const c = buildCommand(id, l);
    const p = spawn(c.file, c.args, { stdio: ['ignore', 'pipe', 'pipe'] }); let err = '';
    p.on('error', (e) => { err += e.message; }); p.stderr.on('data', (d) => { err += d; });
    const dir = path.join(home, 'cfg', 'sessions');
    const f = await until(() => fs.existsSync(dir) && fs.readdirSync(dir).find((x) => x.endsWith('.json')), 30000);
    assert.ok(f, `the window did not open: ${c.file} ${c.args.join(' ')} ${err}`);
    await sleep(1500);
    const focus = await require('../src/focus-terminal').focusTerminal({ pid: parseInt(f, 10), cwd: home });
    console.log(`${id} focus:`, JSON.stringify(focus));
    assert.ok(focus.ok, JSON.stringify(focus));
    if (mac) { assert.notEqual(focus.method, 'activate-app', 'found only the app, not the tab'); await checkReplies(path.join(home, 'cfg'), path.join(home, 'keys'), ['hello $HOME; "x"', '-dash', 'żółw']); }
    process.kill(parseInt(f, 10));
  });
}
