'use strict';
// Brings the existing terminal (window + Windows Terminal tab) that runs a Claude Code
// session to the front. Never opens a new terminal, window or tab.
// macOS: the owning .app, and the tab where its scripting allows. Linux: the X11 window.
// A session inside tmux gets its pane selected first.
const { execFile } = require('child_process');
const path = require('path');
const { processTable, chainOf, ttyPath, tmuxPaneOf, tmuxSelect } = require('./platform/common');

const SCRIPT = path.join(__dirname, 'focus-terminal.ps1').replace(/app\.asar(?=[\\/])/, 'app.asar.unpacked');   // PowerShell can't read inside the packaged app's archive

/**
 * @param {{ pid: number, name?: string, cwd?: string, dryRun?: boolean }} opts
 * @returns {Promise<{ ok: boolean, method: string, message: string, host?: string,
 *   chain?: string[], window?: { hwnd: number, title: string, class: string },
 *   tab?: string|null, tabs?: string[] }>}
 */
function focusTerminal({ pid, name = '', cwd = '', dryRun = false }) {
  if (!Number.isInteger(pid) || pid <= 0) {
    return Promise.resolve({ ok: false, method: 'invalid', message: 'No process id for this agent' });
  }
  if (process.platform === 'darwin' || process.platform === 'linux') return focusPosix({ pid, name, cwd, dryRun });
  if (process.platform !== 'win32') {
    return Promise.resolve({ ok: false, method: 'unsupported', message: 'Not supported on this system' });
  }
  const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT,
    '-TargetPid', String(pid), '-Name', String(name || ''), '-Cwd', String(cwd || '')];
  if (dryRun) args.push('-DryRun');
  return new Promise((resolve) => {
    execFile('powershell.exe', args, { windowsHide: true, timeout: 6000, encoding: 'utf8' }, (err, stdout, stderr) => {
      const line = String(stdout || '').trim().split(/\r?\n/).filter((l) => l.startsWith('{')).pop();
      if (line) {
        try { return resolve(JSON.parse(line)); } catch { /* fall through */ }
      }
      resolve({ ok: false, method: 'error', message: (err && err.killed) ? 'Timed out' : String(stderr || err?.message || 'No output').trim().slice(0, 300) });
    });
  });
}

/** macOS and Linux. Never rejects. */
async function focusPosix({ pid, name, cwd, dryRun }) {
  try {
    const table = await processTable();
    if (!table.has(pid)) return { ok: false, method: 'gone', message: 'This session has ended' };
    const chain = chainOf(table, pid);
    const names = chain.map((e) => path.basename(e.comm));
    const mac = process.platform === 'darwin';
    const platform = mac ? require('./platform/mac') : require('./platform/linux');
    const pane = await tmuxPaneOf(chain);
    // The processes whose window to raise: the tmux client when there is one.
    let host = chain;
    let note = '';
    if (pane) {
      if (dryRun) return { ok: true, method: 'tmux', message: 'Would select tmux pane ' + pane.pane, chain: names, tmux: pane.pane };
      const sel = await tmuxSelect(pane);
      if (!sel.ok) return { ok: false, method: 'tmux', message: "Couldn't select the tmux pane", chain: names };
      note = 'Selected the tmux pane. ';
      const client = sel.clients.map((c) => chainOf(table, c)).find((c) => c.length);
      if (!client) return { ok: true, method: 'tmux', message: note + 'No tmux client shows it yet', chain: names };
      host = client;
    }
    if (mac) {
      const app = platform.appOf(host);
      if (dryRun) return { ok: !!app, method: 'dry-run', message: app ? 'Would open ' + app.name : "Couldn't find the terminal app", host: app && app.name, chain: names, tab: ttyPath(chain[0]) };
      const r = await platform.focus({ app, tty: pane ? null : ttyPath(chain[0]), cwd, name });
      return { ...r, message: note + r.message, chain: names };
    }
    if (dryRun) return { ok: true, method: 'dry-run', message: 'Would raise the X11 window', chain: names };
    const r = await platform.focusWindow(host, { name, cwd });
    // On Wayland the pane is still selected, which is useful on its own.
    return { ...r, ok: r.ok || (!!pane && r.method === 'wayland'), message: note + r.message, chain: names };
  } catch (e) {
    return { ok: false, method: 'error', message: String((e && e.message) || e).slice(0, 200) };
  }
}

module.exports = { focusTerminal };
