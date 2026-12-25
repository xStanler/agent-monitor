'use strict';
const { app, BrowserWindow, screen, ipcMain, Tray, Menu, Notification, nativeImage, globalShortcut, dialog, shell } = require('electron');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const { Collector, CLAUDE_DIR } = require('./collector');
const { readLimits, readStatuslineSnapshot } = require('./limits');
const { ApprovalServer } = require('./approvals');
const { focusTerminal } = require('./focus-terminal');
const { startSession, listTerminals } = require('./new-session');
const { allAgents, watchAgents, installedAgents } = require('./agents');
const claudeHooks = require('./hooks-install');
const agentHooks = require('./agent-connect').create();
const { createStatus } = require('./agent-status');
const { startForegroundWatch } = require('./foreground');
const { watchRemote, withoutLocal, openTarget, readSignIn, apiHeaders } = require('./remote');
const island = require('./island');
const { projectOf, assignLeads } = require('./project');
const { watchUsage, combine } = require('./usage');
const { AGENT_DOCK_DIR } = require('./limits');
const { startPosix } = require('./platform/terminals');
const mac = process.platform === 'darwin' ? require('./platform/mac') : null;
const APP_DIR = path.join(__dirname, '..');
const { sendInput } = require('./send-input');
const { History } = require('./history');
const { BurnMeter } = require('./burn');
const { Vault, findVault } = require('./vault');
const { createNotifier, NOTIFY_DEFAULTS } = require('./notify');
const { resolve: resolveAccent } = require('./accent');

const singleInstance = require('./single-instance');
if (!singleInstance.acquire(app)) { app.quit(); process.exit(0); }
app.setAppUserModelId('AgentMonitor'); // matches the Start menu shortcut, which Windows needs to show notifications

// ---------- settings ----------
const DEFAULTS = {
  dockEnabled: true,
  autoHide: 'maximized',   // 'never' | 'fullscreen' | 'maximized'
  dwellMs: 250,            // how long the cursor must rest on the edge before the dock peeks
  hotZonePx: 3,            // width of the screen-edge strip that triggers a peek
  sliver: true,            // small icon with a blinking dot while hidden and an agent needs you
  contextLimit: 200000,
  dockWidth: 300,
  remoteSessions: true,    // background sessions, and cloud / Remote Control ones from claude.ai
  accountUsage: true,      // plan limits and cloud sessions' tokens from claude.ai, for Home
  usageSyncDir: '',        // a folder the user syncs; each computer writes its token totals there
  island: true,            // macOS with a camera notch: the floating window grows out of the notch
  // Ctrl+Alt is AltGr: avoid letters it types somewhere common (A is ą on a Polish keyboard).
  shortcut: 'Control+Alt+D',      // floating window
  mainShortcut: 'Control+Alt+M',  // main window
  ...NOTIFY_DEFAULTS,
  terminal: '',            // for new sessions on macOS and Linux; '' picks the preferred one
  otherAgents: '',         // commands of agents the app doesn't know, separated by commas
  vaultPath: '',           // memory vault; '' finds the one agents are set up with
  accent: 'orange',        // a name from accent.js or a color like '#4cc38a'
  openAtLogin: true,       // start with Windows, with only the floating window and tray icon
  approvalsEnabled: true,  // answer permission prompts from this app
  approvalWaitSeconds: 90, // how long a permission prompt waits for an answer here before going back to the terminal
};
const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
let settings = { ...DEFAULTS };
function loadSettings() {
  try {
    const saved = JSON.parse(fs.readFileSync(settingsFile(), 'utf8'));
    settings = { ...DEFAULTS, ...saved };
    // Whoever turned off reading claude.ai for the session list stays off until they turn this on.
    if (!('accountUsage' in saved) && saved.remoteSessions === false) settings.accountUsage = false;
  } catch { /* first run */ }
  if (settings.shortcut === 'Control+Alt+A') settings.shortcut = DEFAULTS.shortcut;   // the old default
  // Names this computer's file in the shared usage folder. Random, so it says nothing about the computer.
  if (!/^[A-Za-z0-9-]{8,64}$/.test(String(settings.deviceId || ''))) { settings.deviceId = require('crypto').randomUUID(); saveSettings(); }
}
function saveSettings() {
  try { fs.mkdirSync(path.dirname(settingsFile()), { recursive: true }); fs.writeFileSync(settingsFile(), JSON.stringify(settings, null, 2)); } catch { }
}

// ---------- windows ----------
let mainWin = null, dockWin = null, tray = null;
let lastState = null;
let quitting = false;
const PAD = 10;          // transparent margin around the dock panel (room for its shadow)
const MAX_DOCK_H = 640;
let dockContentH = 160;

function createMainWindow() {
  mainWin = new BrowserWindow({
    width: 1040, height: 720, minWidth: 640, minHeight: 420,
    backgroundColor: '#141415',
    title: 'Agent Monitor',
    autoHideMenuBar: true,
    show: false,
    icon: asset(process.platform === 'win32' ? 'icon.ico' : 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true },
  });
  mainWin.loadFile(path.join(__dirname, 'index.html'));
  // The taskbar ignores the window icon and would show Electron's, so name ours explicitly.
  if (process.platform === 'win32') mainWin.setAppDetails({
    appId: 'AgentMonitor', appIconPath: asset('icon.ico'), appIconIndex: 0,
    relaunchCommand: `"${process.execPath}"` + (app.isPackaged ? '' : ` "${APP_DIR}"`), relaunchDisplayName: 'Agent Monitor',
  });
  if (!startedAtLogin()) mainWin.once('ready-to-show', () => mainWin.show());
  mainWin.on('close', (e) => { if (!quitting) { e.preventDefault(); mainWin.hide(); } });
}

function showMain(sessionId) {
  if (!mainWin) return;
  if (mainWin.isMinimized()) mainWin.restore();
  mainWin.show();
  mainWin.focus();
  if (sessionId) mainWin.webContents.send('focus-session', sessionId);
}

function createDockWindow() {
  dockWin = new BrowserWindow({
    width: settings.dockWidth + PAD * 2, height: 200,
    frame: false, transparent: true, resizable: false, movable: false,
    skipTaskbar: true, alwaysOnTop: true, focusable: false, show: false,
    hasShadow: false, backgroundColor: '#00000000',
    // macOS shows only panels over another app's fullscreen space. Larger than screen: allowed over the menu bar and notch.
    ...(process.platform === 'darwin' ? { type: 'panel', enableLargerThanScreen: true } : {}),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true },
  });
  dockWin.setAlwaysOnTop(true, 'screen-saver');
  // Over other apps' fullscreen spaces too, without turning this into a Dock-less app.
  if (process.platform !== 'win32') dockWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
  dockWin.on('blur', () => setTyping(false));
  dockWin.loadFile(path.join(__dirname, 'dock.html'));
  dockWin.webContents.on('did-finish-load', () => {
    if (lastState) dockWin.webContents.send('state', lastState);
    dockWin.webContents.send('dock:island', islandInfo());
    dockWin.webContents.send('dock:mode', dockMode);
  });
}

// ---------- dock visibility controller ----------
// Modes: 'shown'  - normal desktop, dock always visible and clickable
//        'peek'   - a maximized/fullscreen app is focused, cursor is on the edge: visible & clickable
//        'icon'   - hidden, but an agent needs you: a small click-through icon with a blinking dot
//        'hidden' - window hidden entirely; takes no input at all
let dockMode = 'none';
let hideTimer = null;
let fg = null;                 // latest foreground-window snapshot (winwatch.ps1 or foreground.js)
let hotSince = 0, leaveSince = 0, peekHwnd = 0, suppressPeek = false, forcedPeek = false;
const IGNORED_CLASSES = new Set(['Progman', 'WorkerW', 'Shell_TrayWnd', 'Shell_SecondaryTrayWnd', 'NotifyIconOverflowWindow', 'XamlExplorerHostIslandWindow',
  '_NET_WM_WINDOW_TYPE_DESKTOP', '_NET_WM_WINDOW_TYPE_DOCK', 'com.apple.dock', 'com.apple.loginwindow']);
let lastFocusMode = false;

function dockDisplay() { return screen.getPrimaryDisplay(); }

// ---------- island: on a Mac with a camera notch the floating window grows out of the notch ----------
// Collapsed it is a black shape as tall as the notch, with the app mark and the count beside it while agents run.
// Hovering it (or the shortcut) opens it downwards into the list. It stays over fullscreen apps, so no peeking there.
let notch = null;            // { top, x, width } of the main screen, from platform/mac.js
const isIsland = () => !!notch && settings.island !== false;
async function refreshNotch() {
  if (!mac) return;
  const n = await mac.notch();
  if (JSON.stringify(n) === JSON.stringify(notch)) return;
  notch = n;
  relayoutDock();
  // Settings shows the island option only on a screen with a notch.
  for (const w of [mainWin, dockWin]) if (w && !w.isDestroyed()) w.webContents.send('settings', sharedSettings());
}
function islandRects() {
  return island.islandRects({ display: dockDisplay().bounds, notch, sessions: lastState?.sessions.length || 0, barX: fg?.barX,
    dockWidth: settings.dockWidth, contentH: dockContentH, maxH: MAX_DOCK_H });
}
function islandInfo() {
  if (!isIsland()) return null;
  const r = islandRects();
  return { top: notch.top, nw: notch.width, off: (r.collapsed.width - notch.width) / 2, cw: r.collapsed.width, ow: r.open.width, oh: r.open.height };
}
// Size and place the window for the current mode; the island's shape is drawn by dock.css from islandInfo.
let appliedBounds = '', appliedIsland = '';
function layoutDock() {
  if (!dockWin || dockMode === 'hidden' || dockMode === 'none') return;
  const info = JSON.stringify(islandInfo());
  if (info !== appliedIsland) { appliedIsland = info; dockWin.webContents.send('dock:island', islandInfo()); }
  const b = dockBounds(), k = JSON.stringify(b);
  if (k !== appliedBounds) { appliedBounds = k; dockWin.setBounds(b); }
}
// The layout changed underneath (notch, settings): pick the mode again on the next tick.
function relayoutDock() {
  if (!dockWin) return;
  if (dockMode !== 'hidden') { dockMode = 'none'; appliedBounds = ''; }
  layoutDock();
  dockTick();
}

function dockBounds(mode = dockMode) {
  if (isIsland()) {
    // Always the open size, with room for the shadow: the shape grows inside it, and stays clear of the rounded
    // corners macOS gives every window, so its top edge meets the top of the screen. Click-through while collapsed.
    // Sides: room for the inverted corners (dock.css, --ear) beyond the window's own rounded corners.
    const r = islandRects(), side = 32;
    return { x: r.open.x - side, y: r.open.y, width: r.open.width + side * 2, height: r.open.height + PAD };
  }
  const d = dockDisplay();
  const focus = mode !== 'shown';
  const area = focus ? d.bounds : d.workArea;
  const w = settings.dockWidth + PAD * 2;
  const h = Math.min(dockContentH, MAX_DOCK_H, area.height - 24);
  const x = area.x + area.width - w + (focus ? PAD - 2 : 0);
  // Over a fullscreen app macOS keeps windows below the camera notch strip, so start below it ourselves:
  // the hover zones in dockTick are computed from these bounds and must match where the window really is.
  // The main screen's notch, not the front window's screen: this window is always on the main screen.
  const y = area.y + (focus && notch ? notch.top : 0) + 12;
  return { x: Math.round(x), y: Math.round(y), width: w, height: Math.round(h) };
}

function computeFocusMode() {
  if (settings.autoHide === 'never' || !fg) return false;
  if (fg.pid === process.pid) return lastFocusMode;          // interacting with our own windows: keep as is
  if (IGNORED_CLASSES.has(fg.cls)) return false;
  const [ml, mt, mr, mb] = fg.mon;
  if (mr <= ml || mb <= mt) return false;
  const mid = { x: Math.round((ml + mr) / 2), y: Math.round((mt + mb) / 2) };
  if (screen.getDisplayNearestPoint(fg.units === 'dip' ? mid : screen.screenToDipPoint(mid)).id !== dockDisplay().id) return false; // app is on another monitor
  const [l, t, r, b] = fg.r;
  const fullscreen = l <= ml && t <= mt && r >= mr && b >= mb;
  if (fullscreen) return true;
  return settings.autoHide === 'maximized' && fg.zoomed;
}

function setDockMode(mode) {
  if (!dockWin) return;
  if (mode === dockMode) return;
  const prev = dockMode;
  dockMode = mode;
  clearTimeout(hideTimer);
  dockWin.webContents.send('dock:mode', mode);
  if (mode === 'hidden') {
    hideTimer = setTimeout(() => { if (dockMode === 'hidden') dockWin.hide(); }, prev === 'peek' ? 180 : 0);
    return;
  }
  dockWin.setIgnoreMouseEvents(mode === 'icon' || mode === 'island');
  layoutDock();
  if (!dockWin.isVisible()) dockWin.showInactive();
  dockWin.setAlwaysOnTop(true, 'screen-saver');
}

function hiddenMode() {
  return settings.sliver && lastState?.counts.needsYou > 0 ? 'icon' : 'hidden';
}

function dockTick() {
  if (!dockWin) return;
  if (typing) return;      // stay put while an answer is being written
  if (!settings.dockEnabled) { setDockMode('hidden'); return; }
  if (isIsland()) { islandTick(); return; }
  const focus = computeFocusMode();
  lastFocusMode = focus;
  if (!focus) {
    forcedPeek = false; suppressPeek = false; hotSince = 0;
    setDockMode('shown');
    return;
  }
  const now = Date.now();
  const c = screen.getCursorScreenPoint();
  const d = dockDisplay().bounds;
  const b = dockBounds('peek');
  const inEdge = c.x >= d.x + d.width - settings.hotZonePx && c.x <= d.x + d.width &&
    c.y >= b.y && c.y <= b.y + Math.max(b.height, 240);
  // Hovering the icon (36 px, see #icon in dock.css) opens the window too.
  const onIcon = dockMode === 'icon' && c.x >= d.x + d.width - 44 && c.x <= d.x + d.width && c.y >= b.y + 10 && c.y <= b.y + 46;
  const inHot = inEdge || onIcon;
  const inDock = c.x >= b.x - 12 && c.x <= b.x + b.width + 12 && c.y >= b.y - 12 && c.y <= b.y + b.height + 12;

  if (dockMode === 'peek') {
    const switchedApp = fg && fg.pid !== process.pid && fg.hwnd !== peekHwnd;
    const dismissed = fg && (fg.tab || fg.esc);
    if (switchedApp || dismissed) {
      suppressPeek = inHot || inDock; forcedPeek = false; leaveSince = 0;
      setDockMode(hiddenMode());
      return;
    }
    if (inDock || inHot) { leaveSince = 0; forcedPeek = false; }
    else if (!forcedPeek) {
      if (!leaveSince) leaveSince = now;
      else if (now - leaveSince > 300) { leaveSince = 0; setDockMode(hiddenMode()); }
    }
    return;
  }

  if (!inHot && !inDock) suppressPeek = false;
  if (inHot && !suppressPeek && !(fg && fg.lbtn)) {
    if (!hotSince) hotSince = now;
    if (now - hotSince >= settings.dwellMs) { hotSince = 0; peek(false); return; }
  } else hotSince = 0;
  setDockMode(hiddenMode());
}

function islandTick() {
  const now = Date.now(), c = screen.getCursorScreenPoint(), r = islandRects();
  const near = (b, m) => c.x >= b.x - m && c.x <= b.x + b.width + m && c.y >= b.y - m && c.y <= b.y + b.height + m;
  if (dockMode === 'open') {
    if (near(r.open, 8)) { leaveSince = 0; forcedPeek = false; }
    else if (!forcedPeek) {
      if (!leaveSince) leaveSince = now;
      else if (now - leaveSince > 300) { leaveSince = 0; setDockMode('island'); return; }
    }
    layoutDock();   // the list grew or shrank
    return;
  }
  const over = near(r.hot, 0);
  if (!over) suppressPeek = false;
  if (over && !suppressPeek && !(fg && fg.lbtn)) {
    if (!hotSince) hotSince = now;
    if (now - hotSince >= Math.min(settings.dwellMs, 400)) { hotSince = 0; peek(false); return; }
  } else hotSince = 0;
  setDockMode('island');
  layoutDock();   // agents came or went: the sides appear or go
}

function peek(forced) {
  peekHwnd = fg ? fg.hwnd : 0;
  forcedPeek = forced;
  leaveSince = 0;
  setDockMode(isIsland() ? 'open' : 'peek');
}

// ---------- foreground window watcher ----------
let watcher = null;
function startWatcher() {
  if (process.platform !== 'win32') {
    const w = startForegroundWatch({ ownPid: process.pid, onChange: (s) => { fg = s; } });
    watcher = { kill: () => w.stop() };
    return;
  }
  const script = path.join(__dirname, 'winwatch.ps1').replace(/app\.asar(?=[\\/])/, 'app.asar.unpacked');   // PowerShell can't read inside the packaged app's archive
  watcher = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, String(process.pid)], { windowsHide: true });
  let buf = '';
  watcher.stdout.on('data', (chunk) => {
    buf += chunk.toString();
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (line.startsWith('{')) { try { fg = JSON.parse(line); } catch { } }
    }
  });
  watcher.stderr.on('data', (d) => console.error('[winwatch]', d.toString()));
  watcher.on('exit', () => { watcher = null; if (!quitting) setTimeout(startWatcher, 2000); });
}

// ---------- collector loop ----------
const burn = new BurnMeter();
const collector = new Collector({ onUsage: (ts, delta) => burn.add(ts, delta) });
const history = new History();
const notifier = createNotifier({ Notification, getSettings: () => settings, onClick: (id) => showMain(id), onShown: () => setTimeout(removeStrayShortcut, 1000) });
let collecting = false;
async function collectTick() {
  if (collecting) return;
  collecting = true;
  try {
    baseState = await collector.tick(settings, remote ? remote.background() : []);
    publishState();
  } catch (e) {
    console.error('collector error', e);
  } finally { collecting = false; }
}

// Adds what other sources know to the collector snapshot: plan limits, exact context window
// sizes from the statusline, and permission prompts waiting in the approval server.
let baseState = null;
let remote = null;   // remote.js: background, cloud and Remote Control sessions
let others = null;   // agents other than Claude Code, see agents.js
const status = createStatus({ owner: (pid) => (others ? others.owner(pid) : 0), refresh: () => (others ? others.refresh() : Promise.resolve()), onChange: () => publishState() });
const CLAUDE = { id: 'claude', name: 'Claude Code' };
const NEEDS_KINDS = ['question', 'permission', 'input', 'asked'];
const ASK_FRESH_MS = 30 * 60 * 1000;   // an unanswered closing question stops asking for attention after this
const dismissedAsks = new Map();       // sessionId -> `since` of the turn that was answered or set aside
function enrich(base) {
  // Cloud and Remote Control sessions, minus the ones running here (shown from their session files).
  const cloud = remote ? withoutLocal(remote.cloud(), base.sessions).map((s) => ({ ...s, agent: CLAUDE })) : [];
  const state = { ...base, sessions: [...base.sessions.map((s) => ({ ...s, agent: CLAUDE })), ...(others ? others.sessions().map((s) => ({ ...status.merge(s) })) : []), ...cloud] };
  state.limits = (usage && usage.limits()) || readLimits();
  state.usage = usageOf(base);
  state.burn = burn.snapshot(Date.now(), state.limits);
  const pending = approvals ? approvals.list().map(({ input, ...rest }) => rest) : [];
  state.approvals = pending;
  for (const s of state.sessions) {
    const snap = readStatuslineSnapshot(s.id);
    const size = snap?.context?.size;
    if (size && size > 0 && s.context) {
      s.context = { ...s.context, limit: size, pct: Math.min(100, Math.round((s.context.tokens / size) * 100)) };
    }
    const req = pending.find((p) => (p.agent === CLAUDE.id ? p.sessionId === s.id : s.pid && p.agent === s.agent.id && status.pidOf(p.agent, p.sessionId) === s.pid));
    if (req) {
      s.state = req.questions
        ? { kind: 'question', label: 'Has a question', detail: req.questions[0].question, from: req.agentType || null, approvalId: req.id }
        : { kind: 'permission', label: 'Needs permission', detail: `${req.toolName}${req.summary ? ': ' + req.summary : ''}`, from: req.agentType || null, approvalId: req.id };
    } else if (s.ask && Date.now() - s.since < ASK_FRESH_MS && dismissedAsks.get(s.id) !== s.since) {
      s.state = { kind: 'asked', label: 'Asked you something', detail: s.ask, from: null };
    }
    s.canReply = s.agent.id === CLAUDE.id && !!s.pid && s.status === 'idle' && !req && !(s.jobId && process.platform === 'win32');
    s.needsYou = NEEDS_KINDS.includes(s.state.kind);
    s.project = s.url ? null : projectOf(s.cwd);   // with a url it runs elsewhere, so its folder isn't ours
  }
  assignLeads(state.sessions);
  const rank = { question: 0, permission: 0, input: 1, asked: 1, working: 2, running: 3, idle: 4 };
  // A lead is as urgent as the most urgent of its team, so what needs you stays on top.
  const urgency = (s) => Math.min(rank[s.state.kind], ...state.sessions.filter((x) => x.lead === s.id).map((x) => rank[x.state.kind]));
  state.sessions.sort((a, b) => (urgency(a) - urgency(b)) || (b.lastTs - a.lastTs));
  const more = state.sessions.filter((s) => s.agent.id !== CLAUDE.id || s.remote);
  state.counts = { ...state.counts, working: state.counts.working + more.filter((s) => s.state.kind === 'working').length,
    subagents: state.counts.subagents + more.reduce((n, s) => n + s.subagents.length, 0), sessions: state.sessions.length, needsYou: state.sessions.filter((s) => s.needsYou).length };
  return state;
}
// Home's numbers for the whole account: this computer, the other computers' files and the cloud sessions.
let usage = null;
const HERE = process.platform === 'darwin' ? 'This Mac' : process.platform === 'win32' ? 'This PC' : 'This computer';
function usageOf(base) {
  const h = history.get();
  const here = { days: h?.days?.length ? h.days : base.days, today: base.today, history: h };
  const r = combine({ here, devices: usage ? usage.devices() : [], cloud: usage ? usage.cloud() : null });
  return { ...r, hereLabel: HERE, syncOn: !!settings.usageSyncDir, accountOn: settings.accountUsage !== false };
}
function publishState() {
  if (!baseState) return;
  lastState = enrich(baseState);
  for (const w of [mainWin, dockWin]) if (w && !w.isDestroyed()) w.webContents.send('state', lastState);
  updateTray();
  notifier.update(lastState);
}

async function refreshHistory() {
  try {
    const h = await history.refresh();
    if (usage) await usage.sync(h, baseState?.today);
    if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send('history', h);
  } catch (e) { console.error('history error', e); }
}

// ---------- approvals (PermissionRequest hook → this app) ----------
let approvals = null;
async function startApprovals() {
  if (approvals || !settings.approvalsEnabled) return;
  approvals = new ApprovalServer();
  approvals.on('change', publishState);
  approvals.onReport = (r) => status.report(r);
  try { await approvals.start({ waitSeconds: settings.approvalWaitSeconds }); }
  catch (e) { console.error('approval server failed', e); approvals = null; }
}

async function openTerminalFor(sessionId) {
  const s = lastState?.sessions.find((x) => x.id === sessionId);
  if (!s) return { ok: false, message: 'Agent not found' };
  const t = openTarget(s);
  if (t.url) {
    try { await shell.openExternal(t.url); return { ok: true, message: '' }; }
    catch (e) { return { ok: false, message: `Couldn't open the browser: ${e.message}` }; }
  }
  if (t.attach) {   // a background session: open it in a new terminal
    const cmd = `claude attach ${t.attach}`;   // openTarget allows only a letter or digit first, then [A-Za-z0-9_-]
    if (process.platform === 'win32') return { ok: false, message: `Run "${cmd}" in a terminal` };
    return startPosix({ cwd: s.cwd || require('os').homedir(), prompt: '', terminal: settings.terminal || undefined, start: { bare: cmd, cmd } });
  }
  if (s.remote || s.jobId) return { ok: false, message: 'This session has no terminal here' };
  return focusTerminal({ pid: s.pid, name: s.name, cwd: s.cwd });
}

async function replyTo(sessionId, text) {
  const s = lastState?.sessions.find((x) => x.id === sessionId);
  if (!s) return { ok: false, message: 'This agent is no longer running' };
  if (!s.canReply) return { ok: false, message: 'The agent is busy, try again when it finishes' };
  const r = await sendInput({ pid: s.pid, sessionId: s.id, jobId: s.jobId, text: String(text || '') });
  if (r.ok) { dismissedAsks.set(s.id, s.since); publishState(); }
  return r;
}

// The floating window never takes focus, except while you type an answer in it.
let typing = false;
function setTyping(on) {
  if (!dockWin || on === typing) return;
  typing = on;
  if (on) {
    dockWin.setFocusable(true);
    dockWin.setSkipTaskbar(true);
    dockWin.focus();
  } else {
    if (dockWin.isFocused()) dockWin.blur();   // hands the keyboard back to the app behind
    dockWin.setFocusable(false);
    leaveSince = 0;
  }
}

// ---------- tray ----------
const asset = (n) => path.join(__dirname, '..', 'assets', n);
const makeIcon = (alert) => nativeImage.createFromPath(asset(alert ? 'tray-alert.png' : 'tray.png'));   // drawn by tools/make-icons.js
// The same icon with its orange dot in the user's accent color. The rest of it is grey.
function tinted(icon) {
  const [r, g, b] = resolveAccent(settings.accent).accent;
  const out = nativeImage.createEmpty();
  for (const scaleFactor of icon.getScaleFactors()) {
    const { width, height } = icon.getSize(scaleFactor);
    const px = icon.toBitmap({ scaleFactor });      // BGRA, colors already multiplied by alpha
    const w = Math.round(width * (px.length / 4 === width * height ? 1 : scaleFactor)), h = px.length / 4 / w;
    for (let i = 0; i < px.length; i += 4) {
      if (Math.max(px[i], px[i + 1], px[i + 2]) - Math.min(px[i], px[i + 1], px[i + 2]) < 24) continue;
      const a = px[i + 3] / 255;
      px[i] = b * a; px[i + 1] = g * a; px[i + 2] = r * a;
    }
    out.addRepresentation({ scaleFactor, width: w, height: h, buffer: nativeImage.createFromBitmap(px, { width: w, height: h }).toPNG() });
  }
  return out;
}
const icons = {};
function updateTray() {
  if (!tray || !lastState) return;
  const { counts } = lastState;
  const alert = counts.needsYou > 0;
  tray.setImage(alert ? icons.alert : icons.normal);
  tray.setToolTip(`Agent Monitor — ${counts.sessions} agents, ${counts.working} working, ${counts.needsYou} need you`);
}
function buildTrayMenu() {
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open Agent Monitor', click: () => showMain() },
    { label: 'New session', click: () => { showMain(); mainWin.webContents.send('session:form'); } },
    { label: 'Show floating window', type: 'checkbox', checked: settings.dockEnabled, click: (i) => applySettings({ dockEnabled: i.checked }) },
    { type: 'separator' },
    { label: 'Quit Agent Monitor', click: () => { quitting = true; app.quit(); } },
  ]));
}

// Run from source, Electron adds its own "Electron" Start menu shortcut with our app id when it shows
// a notification, and Windows then uses Electron's name and icon for this app. Remove it again.
function removeStrayShortcut() {
  if (process.platform !== 'win32' || app.isPackaged) return;
  const file = path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Electron.lnk');
  try {
    const l = shell.readShortcutLink(file);
    if (l.appUserModelId === 'AgentMonitor' && l.target.toLowerCase() === process.execPath.toLowerCase() && !l.args) fs.unlinkSync(file);
  } catch { /* not there */ }
}

// ---------- start with Windows ----------
// Linux has no such switch in Electron; an autostart entry does the same there.
function applyOpenAtLogin() {
  if (process.platform === 'linux') {
    const file = path.join(process.env.XDG_CONFIG_HOME || path.join(app.getPath('home'), '.config'), 'autostart', 'agent-monitor.desktop');
    try {
      if (!settings.openAtLogin) { fs.rmSync(file, { force: true }); return; }
      const run = [process.env.APPIMAGE || process.execPath, ...(app.isPackaged ? [] : [APP_DIR]), '--startup'];
      const quoted = run.map((p) => `"${p.replace(/(["`$\\])/g, '\\$1').replace(/%/g, '%%')}"`).join(' ');
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, `[Desktop Entry]\nType=Application\nName=Agent Monitor\nExec=${quoted}\n`);
    } catch (e) { console.error('[autostart]', e.message); }
    return;
  }
  app.setLoginItemSettings({
    name: 'Agent Monitor',
    openAtLogin: settings.openAtLogin,
    path: process.execPath,
    args: [...(app.isPackaged ? [] : [APP_DIR]), '--startup'],
  });
}
// Started by the system at login, so only the floating window and tray icon should appear.
const startedAtLogin = () => process.argv.includes('--startup') || (process.platform === 'darwin' && app.getLoginItemSettings().wasOpenedAtLogin);

// ---------- settings application ----------
function toggleDock() {
  if (isIsland() && settings.dockEnabled) {
    if (dockMode === 'open') { forcedPeek = false; suppressPeek = true; setDockMode('island'); }
    else peek(true);
    return;
  }
  if (dockMode === 'peek') { forcedPeek = false; suppressPeek = true; setDockMode(hiddenMode()); }
  else if (lastFocusMode) peek(true);
  else applySettings({ dockEnabled: !settings.dockEnabled });
}
function toggleMain() {
  if (mainWin && !mainWin.isDestroyed() && mainWin.isVisible() && mainWin.isFocused()) mainWin.hide();
  else showMain();
}
function registerShortcut() {
  globalShortcut.unregisterAll();
  for (const [keys, run] of [[settings.shortcut, toggleDock], [settings.mainShortcut, toggleMain]]) {
    try { if (keys) globalShortcut.register(keys, run); } catch { /* invalid accelerator */ }
  }
}
function applySettings(patch) {
  const prevKeys = settings.shortcut + settings.mainShortcut;
  settings = { ...settings, ...patch };
  settings.dockWidth = Math.max(220, Math.min(480, Number(settings.dockWidth) || DEFAULTS.dockWidth));
  saveSettings();
  if (settings.shortcut + settings.mainShortcut !== prevKeys) registerShortcut();
  if ('openAtLogin' in patch) applyOpenAtLogin();
  if ('accent' in patch && tray) { icons.alert = tinted(makeIcon(true)); updateTray(); }
  if ('otherAgents' in patch && others) others.restart();
  if ('usageSyncDir' in patch || 'accountUsage' in patch) refreshHistory();   // write and read the shared folder now
  // The hook itself is cut off at 120 s (settings.json), so stay below that.
  settings.approvalWaitSeconds = Math.max(5, Math.min(110, Number(settings.approvalWaitSeconds) || DEFAULTS.approvalWaitSeconds));
  if (approvals && !settings.approvalsEnabled) { approvals.stop(); approvals = null; }
  else if (!approvals) startApprovals();
  else if ('approvalWaitSeconds' in patch) approvals.setWaitSeconds(settings.approvalWaitSeconds);
  if ('island' in patch) relayoutDock(); else layoutDock();
  if (tray) buildTrayMenu();
  for (const w of [mainWin, dockWin]) if (w && !w.isDestroyed()) w.webContents.send('settings', sharedSettings());
  collectTick();
}

// ---------- IPC ----------
// hasNotch is not a setting: it tells Settings whether to offer the island.
const sharedSettings = () => ({ ...settings, hasNotch: !!notch });
ipcMain.handle('settings:get', () => sharedSettings());
ipcMain.handle('settings:set', (_e, patch) => { delete patch?.hasNotch; applySettings(patch || {}); return sharedSettings(); });
ipcMain.handle('state:get', () => lastState);
ipcMain.handle('detail:get', (_e, sessionId, agentId) => {
  const s = lastState?.sessions.find((x) => x.id === sessionId);
  if (s && (s.agent.id !== CLAUDE.id || s.remote)) return { sessionId, agentId: null, kind: 'session', session: s, subagent: null, model: null, context: null, tokens: null, events: s.remote ? [] : status.events(s.pid), now: Date.now() };
  const d = collector.detail(sessionId, agentId || null, settings);
  if (d && s) {
    d.session = s;   // enriched: approvals, exact context size
    if (!agentId) d.context = s.context;
  }
  return d;
});
// The memory vault as a graph: { sid } for a session's page, { page, project, sid } for the Memory page.
const vault = new Vault();
const vaultRoot = () => findVault({ chosen: settings.vaultPath, claudeDir: CLAUDE_DIR });
ipcMain.handle('memory:get', async (_e, { sid, project, page } = {}) => {
  const root = vaultRoot();
  await vault.load(root);
  if (!root) return { root: null, missing: settings.vaultPath || '' };
  const live = lastState?.sessions || [];
  const used = sid ? vault.usedBy(collector.touched(sid)) : new Map();
  const own = page ? project || null : vault.projectFor(live.find((x) => x.id === sid)?.cwd);
  const titles = new Map((history.get()?.sessions || []).map((s) => [s.sessionId, s.title]));
  const sessions = !page ? [] : [...new Set([...live.map((x) => x.id), ...collector.mainFiles.keys()])]
    .filter((id) => vault.usedBy(collector.touched(id)).size)
    .map((id) => { const s = live.find((x) => x.id === id); return { id, name: s?.name || titles.get(id) || id.slice(0, 8), live: !!s }; });
  // With a session, only the notes it read or changed: from every project (or the chosen one), each entry opened so a used one is never folded into its project.
  const g = sid ? onlyUsed(used.size ? vault.graph({ project: page ? own : null, used, few: Infinity }) : null)
    : page || own ? vault.graph({ project: own, used }) : { nodes: [], links: [], older: 0 };
  const count = (how) => g.nodes.filter((n) => n.used === how).length;
  return { root, project: own, projects: vault.projects(), sessions, notes: vault.notes.length, read: count('read'), changed: count('changed'), ...g };
});
function onlyUsed(g) {
  if (!g) return { nodes: [], links: [], older: 0 };
  const nodes = g.nodes.filter((n) => n.used), keep = new Set(nodes.map((n) => n.id));
  return { nodes, links: g.links.filter(([a, b]) => keep.has(a) && keep.has(b)), older: 0 };
}
ipcMain.handle('memory:note', (_e, id) => vault.text(id));
ipcMain.handle('memory:open', async (_e, id) => {
  const n = vault.text(id);           // only notes of the vault, never a path from the page
  if (!n) return false;
  const file = path.join(vault.root, n.file);
  try { await shell.openExternal('obsidian://open?path=' + encodeURIComponent(file)); } catch { shell.showItemInFolder(file); }
  return true;
});
ipcMain.handle('memory:browse', async () => {
  const r = await dialog.showOpenDialog(mainWin, { title: 'Memory vault', defaultPath: vaultRoot() || undefined, properties: ['openDirectory'] });
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.on('dock:height', (_e, h) => {
  const nh = Math.max(60, Math.ceil(Number(h) || 0));
  if (nh === dockContentH) return;
  dockContentH = nh;
  layoutDock();
});
ipcMain.on('open-dashboard', (_e, sessionId) => showMain(sessionId));
ipcMain.handle('history:get', () => history.get());
// Folders to start a session in: the last one used, then the most recently active projects.
ipcMain.handle('session:folders', () => {
  const recent = (history?.get()?.projects || []).map((p) => p.project);
  const live = (lastState?.sessions || []).map((s) => s.cwd);
  return [...new Set([settings.lastFolder, ...recent, ...live])].filter((f) => f && path.isAbsolute(f) && fs.existsSync(f)).slice(0, 12);
});
// Connection to Claude Code: entries in its settings.json, made only when the user asks.
ipcMain.handle('connect:status', () => claudeHooks.status());
ipcMain.handle('connect:set', (_e, on) => (on ? claudeHooks.install({ statusLine: true, permission: true }) : claudeHooks.uninstall()));
ipcMain.handle('connect:limits', () => claudeHooks.install({ statusLine: true, chain: true }));
// The same for other agents, one by one.
const connectable = async () => agentHooks.list((await installedAgents(settings.otherAgents)).map((a) => a.id));
ipcMain.handle('connect:agents', connectable);
ipcMain.handle('connect:agent', async (_e, id, on) => ({ ...agentHooks.set(id, !!on), list: await connectable() }));
ipcMain.handle('session:agents', async () => ({ list: await installedAgents(settings.otherAgents), last: settings.lastAgent || 'claude' }));
ipcMain.handle('session:terminals', () => listTerminals());
ipcMain.handle('usage:browse', async () => {
  const r = await dialog.showOpenDialog(mainWin, { title: 'Folder you sync between your computers', defaultPath: settings.usageSyncDir || undefined, properties: ['openDirectory', 'createDirectory'] });
  if (r.canceled) return sharedSettings();
  applySettings({ usageSyncDir: r.filePaths[0] });
  return sharedSettings();
});
ipcMain.handle('session:browse', async (_e, from) => {
  const r = await dialog.showOpenDialog(mainWin, { title: 'Folder for the new session', defaultPath: from || undefined, properties: ['openDirectory', 'createDirectory'] });
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.handle('session:start', async (_e, cwd, prompt, agent) => {
  const r = await startSession({ cwd, prompt, agent, otherAgents: settings.otherAgents, terminal: settings.terminal || undefined });
  if (r.ok) applySettings({ lastFolder: cwd, lastAgent: agent || 'claude' });
  return r;
});
ipcMain.handle('reply:send', (_e, sessionId, text) => replyTo(sessionId, text));
ipcMain.on('ask:dismiss', (_e, sessionId) => {
  const s = lastState?.sessions.find((x) => x.id === sessionId);
  if (s) { dismissedAsks.set(sessionId, s.since); publishState(); }
});
ipcMain.on('typing', (e, on) => { if (dockWin && e.sender === dockWin.webContents) setTyping(!!on); });
ipcMain.handle('terminal:focus', (_e, sessionId) => openTerminalFor(sessionId));
ipcMain.handle('approval:decide', (_e, id, decision, message) => (approvals ? approvals.decide(id, decision, message) : false));

// ---------- lifecycle ----------
app.on('second-instance', (_e, argv) => { if (singleInstance.wantsWindow(argv)) showMain(); });
app.whenReady().then(() => {
  // Run from source, the Dock shows Electron's atom; a packaged build already has our icon.
  if (process.platform === 'darwin' && !app.isPackaged) app.dock?.setIcon(asset('icon.png'));
  loadSettings();
  icons.normal = makeIcon(false);
  icons.alert = tinted(makeIcon(true));
  createMainWindow();
  createDockWindow();
  tray = new Tray(icons.normal);
  tray.on('click', () => showMain());
  buildTrayMenu();
  removeStrayShortcut();
  registerShortcut();
  applyOpenAtLogin();
  if (app.isPackaged) { claudeHooks.refresh(); agentHooks.refresh(); }   // after an update; touches only what is already connected
  startWatcher();
  others = watchAgents({ agents: () => allAgents(settings.otherAgents), onChange: publishState });
  startApprovals();
  usage = watchUsage({
    getSettings: () => settings, readSignIn, headers: (auth) => ({ ...apiHeaders(auth), 'anthropic-beta': 'oauth-2025-04-20' }),
    cachePath: path.join(AGENT_DOCK_DIR, 'cloud-usage.json'), onChange: publishState,
    name: require('os').hostname().replace(/\.local$/, ''), platform: process.platform,
  });
  remote = watchRemote({ enabled: () => settings.remoteSessions !== false, onChange: publishState,
    usage: () => settings.accountUsage !== false, onRows: (rows) => { if (settings.accountUsage !== false) usage.addCloudRows(rows); } });
  collectTick();
  setInterval(collectTick, 1000);
  refreshHistory();
  setInterval(refreshHistory, 30000);
  setInterval(dockTick, 80);
  refreshNotch();
  const displaysChanged = () => { refreshNotch(); layoutDock(); };
  for (const e of ['display-metrics-changed', 'display-added', 'display-removed']) screen.on(e, displaysChanged);
});
app.on('activate', () => showMain());   // macOS: click on the Dock icon
app.on('before-quit', () => { quitting = true; });
app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  if (watcher) watcher.kill();
  if (remote) remote.stop();
  if (usage) usage.stop();
  if (others) others.stop();
  if (approvals) approvals.stop();   // pending prompts go back to the terminal
});
app.on('window-all-closed', (e) => e.preventDefault());
