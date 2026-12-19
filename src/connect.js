'use strict';
// Connecting to Claude Code: the banner shown until it's set up or put off, and the Settings entry.
(() => {
  const $ = (id) => document.getElementById(id);
  const api = window.dock, banner = $('connect'), text = $('connect-text'), state = $('connect-state'), toggle = $('connect-toggle');
  let connected = false;

  function show(s, later) {
    connected = s.permission === 'ours';
    const limits = s.statusLine === 'ours' ? '' : s.statusLine === 'other'
      ? ' Plan limits are not shown, because you use your own status line.' : ' Plan limits are not shown.';
    state.textContent = s.error ? `Could not read Claude Code's settings. ${s.error}`
      : connected ? 'Connected. Claude Code sessions started from now on can be answered here.' + limits
      : 'Not connected. Claude Code prompts can only be answered in the terminal.';
    toggle.textContent = connected ? 'Disconnect' : 'Connect';
    toggle.disabled = !!s.error;
    banner.hidden = connected || !!s.error || later;
  }
  async function load() {
    const [s, settings] = await Promise.all([api.connectStatus(), api.getSettings()]);
    show(s, !!settings.connectLater);
  }
  async function set(on) {
    const r = await api.connect(on);
    if (!r.ok) { state.textContent = text.textContent = `Nothing was changed. ${r.error}`; return; }
    if (!on) await api.setSettings({ connectLater: true });   // disconnected on purpose: don't ask again
    load();
  }
  $('connect-yes').addEventListener('click', () => set(true));
  $('connect-later').addEventListener('click', async () => { await api.setSettings({ connectLater: true }); load(); });
  toggle.addEventListener('click', () => set(!connected));
  $('btn-settings').addEventListener('click', load);
  load();
})();
