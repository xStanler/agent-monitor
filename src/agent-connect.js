'use strict';
// Connecting agents other than Claude Code: adds our hook (hooks/agent-hook.js) or plugin to the agent's own
// user settings, only when the user presses Connect, and takes exactly that out again on Disconnect.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { isObj, writeAtomic, readJson, saveJson } = require('./json-file');
const { detectNode } = require('./hooks-install');

const MARK = /agent-dock[\\/]hooks[\\/]agent-hook\.(js|cmd|sh)"/;
const slash = (p) => String(p).replace(/\\/g, '/');
const PERMISSION_TIMEOUT = 120;   // seconds; the app's own wait (<= 110 s) must stay below this

function create({ env = process.env, home = os.homedir(), platform = process.platform, configDir, sourceDir, hasNode, appExe } = {}) {
  const win = platform === 'win32';
  const baseDir = path.join(configDir || env.CLAUDE_CONFIG_DIR || path.join(home, '.claude'), 'agent-dock');
  const hooksDir = path.join(baseDir, 'hooks');
  const source = sourceDir || path.join(__dirname, '..', 'hooks');
  const exe = appExe || env.APPIMAGE || env.PORTABLE_EXECUTABLE_FILE || process.execPath;
  const nodeFound = () => (hasNode !== undefined ? hasNode : detectNode(env, platform));
  const codexDir = env.CODEX_HOME || path.join(home, '.codex');
  const copilotDir = env.COPILOT_HOME || path.join(home, '.copilot');
  const opencodeDir = path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'opencode');

  // The same text runs in sh, cmd.exe and PowerShell. Without Node the app itself runs the script, through a
  // small file, so the command never changes and Codex doesn't ask for another review after an update.
  function command(agent, event) {
    const file = (x) => `"${slash(path.join(hooksDir, 'agent-hook.' + x))}"`;
    if (nodeFound()) return `node ${file('js')} ${agent} ${event}`;
    return win ? `cmd /c "${path.join(hooksDir, 'agent-hook.cmd')}" ${agent} ${event}` : `sh ${file('sh')} ${agent} ${event}`;
  }
  const hook = (agent, event, extra) => ({ type: 'command', command: command(agent, event), ...extra });

  const AGENTS = {
    codex: {
      name: 'Codex', dir: codexDir, file: path.join(codexDir, 'hooks.json'), answers: true,
      note: 'Codex asks about new hooks the next time it starts: choose Trust all, or review them first',
      groups() {
        const quick = ['SessionStart', 'UserPromptSubmit', 'Stop', 'Interrupt', 'SessionEnd', 'SubagentStart', 'SubagentStop'];
        return [
          ...quick.map((e) => [e, { hooks: [hook('codex', e, { timeout: e === 'SessionEnd' || e === 'Interrupt' ? 3 : 10 })] }]),
          ...['PreToolUse', 'PostToolUse'].map((e) => [e, { hooks: [hook('codex', e, { timeout: 10, async: true })] }]),   // don't slow tools down
          ['PermissionRequest', { hooks: [hook('codex', 'PermissionRequest', { timeout: PERMISSION_TIMEOUT, statusMessage: 'Waiting for your answer in Agent Monitor' })] }],
        ];
      },
    },
    gemini: {
      name: 'Gemini CLI', dir: path.join(home, '.gemini'), needs: 'gemini', file: path.join(home, '.gemini', 'settings.json'),
      groups: () => ['SessionStart', 'BeforeAgent', 'BeforeTool', 'AfterTool', 'AfterAgent', 'Notification', 'SessionEnd']
        .map((e) => [e, { hooks: [hook('gemini', e, { name: 'agent-monitor', timeout: 10000 })] }]),
    },
    antigravity: {
      name: 'Antigravity', dir: path.join(home, '.gemini', 'antigravity-cli'), needs: 'antigravity', file: path.join(home, '.gemini', 'config', 'hooks.json'),
      block: () => ({
        ...Object.fromEntries(['SessionStart', 'PreInvocation', 'Stop'].map((e) => [e, [hook('antigravity', e, { timeout: 10 })]])),
        ...Object.fromEntries(['PreToolUse', 'PostToolUse'].map((e) => [e, [{ matcher: '*', hooks: [hook('antigravity', e, { timeout: 10 })] }]])),
      }),
    },
    copilot: {
      // preToolUse is left out on purpose: Copilot refuses the tool when such a hook fails to start.
      name: 'Copilot CLI', dir: copilotDir, own: path.join(copilotDir, 'hooks', 'agent-monitor.json'),
      content: () => JSON.stringify({ version: 1, hooks: Object.fromEntries(
        ['sessionStart', 'sessionEnd', 'userPromptSubmitted', 'postToolUse', 'agentStop', 'subagentStart', 'subagentStop', 'notification']
          .map((e) => [e, [hook('copilot', e, { timeoutSec: 10 })]])) }, null, 2) + '\n',
      isOurs: (t) => MARK.test(t.replace(/\\"/g, '"').replace(/\\\\/g, '\\')),
    },
    opencode: {
      // Before it loads a first plugin, OpenCode installs a package with npm. In 1.19.6 that can wait forever for
      // npm's audit request, with an empty screen, so the audit is turned off for that folder.
      extra: { file: path.join(opencodeDir, '.npmrc'), text: '# Added by Agent Monitor: OpenCode can hang on npm audit while it sets up plugins\naudit=false\n' },
      note: 'The first start of OpenCode after this can take up to a minute',
      name: 'OpenCode', dir: opencodeDir, own: path.join(opencodeDir, 'plugins', 'agent-monitor.js'), answers: true,
      content: () => fs.readFileSync(path.join(source, 'opencode-plugin.mjs'), 'utf8').replace('__SERVER_FILE__', slash(path.join(baseDir, 'server.json'))),
      isOurs: (t) => t.startsWith('// Agent Monitor plugin'),
    },
  };

  const ours = (h) => isObj(h) && typeof h.command === 'string' && MARK.test(h.command);
  const groupOurs = (g) => isObj(g) && Array.isArray(g.hooks) && g.hooks.some(ours);

  function writeScripts() {
    const put = (name, text) => {
      const f = path.join(hooksDir, name);
      let cur = null;
      try { cur = fs.readFileSync(f, 'utf8'); } catch { /* new */ }
      if (cur !== text) writeAtomic(f, text);
    };
    put('agent-hook.js', fs.readFileSync(path.join(source, 'agent-hook.js'), 'utf8'));
    if (win) put('agent-hook.cmd', `@echo off\r\nchcp 65001 >nul\r\nset ELECTRON_RUN_AS_NODE=1\r\n"${exe.replace(/%/g, '%%')}" "%~dp0agent-hook.js" %*\r\n`);
    else put('agent-hook.sh', `ELECTRON_RUN_AS_NODE=1 exec "${exe.replace(/(["\\$`])/g, '\\$1')}" "$(dirname "$0")/agent-hook.js" "$@"\n`);
  }

  // Takes our hooks out of a { Event: [group] } map; everything else stays as it is.
  function strip(hooks) {
    for (const [event, groups] of Object.entries(hooks)) {
      if (!Array.isArray(groups) || !groups.some(groupOurs)) continue;
      const kept = groups.flatMap((g) => {
        if (!groupOurs(g)) return [g];
        const rest = g.hooks.filter((h) => !ours(h));
        return rest.length ? [{ ...g, hooks: rest }] : [];
      });
      if (kept.length) hooks[event] = kept; else delete hooks[event];
    }
  }

  function connected(a) {
    if (a.own) { try { return { on: a.isOurs(fs.readFileSync(a.own, 'utf8')) }; } catch { return { on: false }; } }
    const s = readJson(a.file);
    if (s.error) return { on: false, error: s.error };
    if (a.block) return { on: isObj(s.data['agent-monitor']) };
    return { on: isObj(s.data.hooks) && Object.values(s.data.hooks).some((g) => Array.isArray(g) && g.some(groupOurs)) };
  }

  /** The agents that can be connected and are on this computer. `installed`: ids of agents whose command was found. */
  function list(installed = []) {
    return Object.entries(AGENTS)
      .map(([id, a]) => ({ id, name: a.name, answers: !!a.answers, note: a.note || '', ...connected(a), here: installed.includes(id) || (!a.needs && fs.existsSync(a.dir)) }))
      .filter((a) => a.here || a.on).map(({ here, ...a }) => a);
  }

  function set(id, on) {
    const a = AGENTS[id];
    if (!a) return { ok: false, error: 'This agent cannot be connected' };
    try {
      if (on) writeScripts();
      if (a.own) {
        let cur = null;
        try { cur = fs.readFileSync(a.own, 'utf8'); } catch { /* none */ }
        if (cur !== null && !a.isOurs(cur)) return { ok: false, error: `${a.own} exists and is not from Agent Monitor` };
        if (on) { const text = a.content(); if (text !== cur) writeAtomic(a.own, text); }
        else if (cur !== null) fs.unlinkSync(a.own);
        if (a.extra) {   // only when there is no such file yet, and only taken away unchanged
          let have = null;
          try { have = fs.readFileSync(a.extra.file, 'utf8'); } catch { /* none */ }
          if (on && have === null) writeAtomic(a.extra.file, a.extra.text);
          else if (!on && have === a.extra.text) fs.unlinkSync(a.extra.file);
        }
        return { ok: true };
      }
      const s = readJson(a.file);
      if (s.error) return { ok: false, error: s.error };
      const before = JSON.stringify(s.data);
      if (a.block) {
        if (on) s.data['agent-monitor'] = a.block(); else delete s.data['agent-monitor'];
      } else {
        if (s.data.hooks !== undefined && !isObj(s.data.hooks)) return { ok: false, error: `"hooks" in ${path.basename(a.file)} has an unknown form` };
        const hooks = s.data.hooks || {};
        strip(hooks);
        if (on) for (const [event, group] of a.groups()) hooks[event] = [...(Array.isArray(hooks[event]) ? hooks[event] : []), group];
        if (Object.keys(hooks).length) s.data.hooks = hooks; else delete s.data.hooks;
      }
      if (JSON.stringify(s.data) !== before) saveJson(a.file, s, s.data);
      return { ok: true };
    } catch (e) { return { ok: false, error: e.message }; }
  }

  // After an app update: newer scripts for what is already connected. Never connects anything new.
  function refresh() {
    const on = Object.keys(AGENTS).filter((id) => connected(AGENTS[id]).on);
    if (!on.length) return;
    try { writeScripts(); } catch (e) { console.error('[connect]', e.message); }
    if (on.includes('opencode')) set('opencode', true);
  }

  return { list, set, refresh, command, hooksDir };
}

module.exports = { create };
