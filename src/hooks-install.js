'use strict';
// Connects the app to Claude Code: copies the two hook scripts to a stable folder and registers them
// in <CLAUDE_CONFIG_DIR or ~/.claude>/settings.json (statusLine + hooks.PermissionRequest).
//
// Rules: other settings are never reordered or dropped; a settings.json that does not parse is left
// alone; every change is preceded by a timestamped backup and written atomically (symlinks followed);
// someone else's statusLine is only replaced with force. With chain (macOS, Linux) ours runs in its place,
// reads the plan limits, then runs theirs and prints its output; theirs is saved and Disconnect puts it back.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { isObj, writeAtomic, readJson, saveJson } = require('./json-file');

const SCRIPTS = { statusLine: 'statusline.js', permission: 'permission-request.js' };
const OURS_RE = /agent-dock[\\/]hooks[\\/](statusline|permission-request)\.js["']?\s*$/;
const PERMISSION_TIMEOUT = 120;   // seconds; the app's own wait (<= 110 s) must stay below this

const slash = (p) => String(p).replace(/\\/g, '/');
const isOursCommand = (c, kind) => typeof c === 'string' && (() => {
  const m = OURS_RE.exec(c);
  return !!m && (!kind || m[1] === (kind === 'statusLine' ? 'statusline' : 'permission-request'));
})();

function findOnPath(names, env, platform) {
  const sep = platform === 'win32' ? ';' : ':';
  for (const dir of String(env.PATH || env.Path || '').split(sep)) {
    if (!dir) continue;
    for (const n of names) {
      const f = path.join(dir.replace(/^"|"$/g, ''), n);
      try { if (fs.statSync(f).isFile()) return f; } catch { /* next */ }
    }
  }
  return null;
}

function detectNode(env, platform) {
  return !!findOnPath(platform === 'win32' ? ['node.exe'] : ['node'], env, platform);
}

// Claude Code runs commands in Git Bash when it is installed (Windows only), else in PowerShell.
function detectGitBash(env, platform) {
  if (platform !== 'win32') return true;
  const cands = [env.CLAUDE_CODE_GIT_BASH_PATH,
    env.ProgramFiles && path.join(env.ProgramFiles, 'Git', 'bin', 'bash.exe'),
    env['ProgramFiles(x86)'] && path.join(env['ProgramFiles(x86)'], 'Git', 'bin', 'bash.exe'),
    env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs', 'Git', 'bin', 'bash.exe')];
  if (cands.some((c) => c && fs.existsSync(c))) return true;
  const git = findOnPath(['git.exe'], env, platform);
  return !!git && fs.existsSync(path.join(path.dirname(git), '..', 'bin', 'bash.exe'));
}

const shQuote = (s) => '"' + s.replace(/(["\\$`])/g, '\\$1') + '"';
const psQuote = (s) => '"' + s.replace(/(["`$])/g, '`$1') + '"';

function create(opts = {}) {
  const env = opts.env || process.env;
  const platform = opts.platform || process.platform;
  const configDir = opts.configDir || env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
  const sourceDir = opts.sourceDir || path.join(__dirname, '..', 'hooks');
  const hooksDir = path.join(configDir, 'agent-dock', 'hooks');
  const settingsFile = path.join(configDir, 'settings.json');
  const originalFile = path.join(configDir, 'agent-dock', 'statusline-original.json');   // theirs, while chained
  const forgetOriginal = () => { try { fs.unlinkSync(originalFile); } catch { /* absent */ } };
  const canChain = (sl) => platform !== 'win32' && isObj(sl) && typeof sl.command === 'string';
  // AppImage mounts at a new path on every run: its own file is the stable one.
  const appExe = opts.appExe || env.APPIMAGE || env.PORTABLE_EXECUTABLE_FILE || process.execPath;

  const hasNode = () => (opts.hasNode !== undefined ? opts.hasNode : detectNode(env, platform));
  const hasGitBash = () => (opts.hasGitBash !== undefined ? opts.hasGitBash : detectGitBash(env, platform));

  function commandFor(kind) {
    const script = slash(path.join(hooksDir, SCRIPTS[kind]));
    const bash = platform !== 'win32' || hasGitBash();
    if (hasNode()) return `node ${bash ? shQuote(script) : psQuote(script)}`;
    const exe = slash(appExe);
    return bash
      ? `ELECTRON_RUN_AS_NODE=1 ${shQuote(exe)} ${shQuote(script)}`
      : `$env:ELECTRON_RUN_AS_NODE=1; & ${psQuote(exe)} ${psQuote(script)}`;
  }

  // Whether an existing command still runs our script. Apps started from a desktop see a shorter PATH
  // than terminals do, so "node" not being found here doesn't mean the command needs changing.
  function stillGood(command, kind) {
    const c = String(command);
    return c.includes(slash(path.join(hooksDir, SCRIPTS[kind]))) && (/^node /.test(c) || c.includes(slash(appExe)));
  }

  // ----- files -----
  const readSettings = () => readJson(settingsFile);
  const saveSettings = (s, data) => saveJson(settingsFile, s, data);

  function copyScripts() {
    let changed = false;
    fs.mkdirSync(hooksDir, { recursive: true });
    for (const name of Object.values(SCRIPTS)) {
      const src = fs.readFileSync(path.join(sourceDir, name));
      const dst = path.join(hooksDir, name);
      let cur = null;
      try { cur = fs.readFileSync(dst); } catch { /* new */ }
      if (cur && cur.equals(src)) continue;
      writeAtomic(dst, src);
      changed = true;
    }
    return changed;
  }

  // ----- inspection -----
  const permissionGroups = (data) => (Array.isArray(data.hooks?.PermissionRequest) ? data.hooks.PermissionRequest : []);
  const isOursHook = (h) => isObj(h) && isOursCommand(h.command, 'permission');

  function inspect(data) {
    const sl = data.statusLine;
    const statusLine = !sl ? 'none' : (isObj(sl) && isOursCommand(sl.command, 'statusLine') ? 'ours' : 'other');
    const permission = permissionGroups(data).some((g) => isObj(g) && Array.isArray(g.hooks) && g.hooks.some(isOursHook)) ? 'ours' : 'none';
    return { statusLine, permission };
  }

  function status() {
    const s = readSettings();
    if (s.error) return { statusLine: 'none', permission: 'none', error: s.error };
    const r = inspect(s.data);
    if (r.statusLine === 'other' && canChain(s.data.statusLine)) r.chainable = true;
    r.scripts = Object.values(SCRIPTS).every((n) => fs.existsSync(path.join(hooksDir, n)));
    return r;
  }

  // ----- changes -----
  function applyInstall(data, { statusLine, permission, force, keep, chain }) {
    const res = { statusLine: 'unchanged', permission: 'unchanged' };
    let changed = false;
    if (statusLine) {
      const cur = inspect(data).statusLine;
      const chained = cur === 'other' && chain && canChain(data.statusLine);
      if (cur === 'other' && !force && !chained) res.statusLine = 'skipped-other';
      else {
        const cmd = commandFor('statusLine');
        if (chained) writeAtomic(originalFile, JSON.stringify(data.statusLine));
        else if (cur !== 'ours') forgetOriginal();
        const prev = cur === 'ours' || chained ? data.statusLine : {};
        if (prev.type !== 'command' || (prev.command !== cmd && !(keep && stillGood(prev.command, 'statusLine')))) {
          data.statusLine = { ...prev, type: 'command', command: cmd };
          res.statusLine = cur === 'none' ? 'installed' : 'updated';
          changed = true;
        }
      }
    }
    if (permission) {
      const cmd = commandFor('permission');
      let found = false, upd = false;
      for (const g of permissionGroups(data)) {
        if (!isObj(g) || !Array.isArray(g.hooks)) continue;
        for (const h of g.hooks) {
          if (!isOursHook(h)) continue;
          found = true;
          if (h.command !== cmd && !(keep && stillGood(h.command, 'permission'))) { h.command = cmd; upd = true; }
          if (h.type !== 'command') { h.type = 'command'; upd = true; }
          if (h.timeout === undefined) { h.timeout = PERMISSION_TIMEOUT; upd = true; }
        }
      }
      if (!found) {
        if (!isObj(data.hooks)) data.hooks = {};
        if (!Array.isArray(data.hooks.PermissionRequest)) data.hooks.PermissionRequest = [];
        data.hooks.PermissionRequest.push({ matcher: '', hooks: [{ type: 'command', command: cmd, timeout: PERMISSION_TIMEOUT }] });
        res.permission = 'installed'; changed = true;
      } else if (upd) { res.permission = 'updated'; changed = true; }
    }
    return { res, changed };
  }

  function install({ statusLine = false, permission = false, force = false, keep = false, chain = false } = {}) {
    const s = readSettings();
    if (s.error) return { ok: false, error: s.error };
    try {
      const scriptsChanged = (statusLine || permission) ? copyScripts() : false;
      const { res, changed } = applyInstall(s.data, { statusLine, permission, force, keep, chain });
      let backupFile = null;
      if (changed) backupFile = saveSettings(s, s.data);
      return { ok: true, ...res, scriptsChanged, backup: backupFile, status: status() };
    } catch (e) { return { ok: false, error: e.message }; }
  }

  function uninstall() {
    const s = readSettings();
    if (s.error) return { ok: false, error: s.error };
    try {
      const data = s.data;
      let changed = false;
      const res = { statusLine: 'unchanged', permission: 'unchanged' };
      if (inspect(data).statusLine === 'ours') {
        const original = readJson(originalFile);
        if (original.error) return { ok: false, error: original.error };
        if (original.exists) { data.statusLine = original.data; res.statusLine = 'restored'; }
        else { delete data.statusLine; res.statusLine = 'removed'; }
        changed = true;
      }
      const groups = permissionGroups(data);
      if (groups.length) {
        const kept = [];
        for (const g of groups) {
          if (!isObj(g) || !Array.isArray(g.hooks) || !g.hooks.some(isOursHook)) { kept.push(g); continue; }
          const rest = g.hooks.filter((h) => !isOursHook(h));
          if (rest.length) kept.push({ ...g, hooks: rest });
          res.permission = 'removed'; changed = true;
        }
        if (res.permission === 'removed') {
          if (kept.length) data.hooks.PermissionRequest = kept;
          else { delete data.hooks.PermissionRequest; if (!Object.keys(data.hooks).length) delete data.hooks; }
        }
      }
      let backupFile = null;
      if (changed) backupFile = saveSettings(s, data);
      forgetOriginal();
      for (const n of Object.values(SCRIPTS)) { try { fs.unlinkSync(path.join(hooksDir, n)); } catch { /* absent */ } }
      return { ok: true, ...res, backup: backupFile, status: status() };
    } catch (e) { return { ok: false, error: e.message }; }
  }

  // After an app update (or when node/app moved): bring the copies and the commands up to date,
  // but only for the parts that are already connected. Never connects anything new.
  function refresh() {
    const s = readSettings();
    if (s.error) return { ok: false, error: s.error };
    const cur = inspect(s.data);
    if (cur.statusLine !== 'ours' && cur.permission !== 'ours') return { ok: true, statusLine: 'unchanged', permission: 'unchanged', scriptsChanged: false };
    return install({ statusLine: cur.statusLine === 'ours', permission: cur.permission === 'ours', keep: true });
  }

  return { status, install, uninstall, refresh, commandFor, hooksDir, settingsFile };
}

const defaultInstaller = () => create();
module.exports = {
  create,
  status: () => defaultInstaller().status(),
  install: (o) => defaultInstaller().install(o),
  uninstall: () => defaultInstaller().uninstall(),
  refresh: () => defaultInstaller().refresh(),
  isOursCommand,
  detectNode,
};
