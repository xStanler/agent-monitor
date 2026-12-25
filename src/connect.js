'use strict';
// Connecting to Claude Code: the banner shown until it's set up or put off, and the Settings entry.
(() => {
  const $ = (id) => document.getElementById(id);
  const api = window.dock, banner = $('connect'), text = $('connect-text'), state = $('connect-state'), toggle = $('connect-toggle');
  const limitsButton = $('connect-limits');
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
    limitsButton.hidden = !(connected && s.chainable);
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
  limitsButton.addEventListener('click', async () => {
    const r = await api.connectLimits();
    if (!r.ok) { state.textContent = `Nothing was changed. ${r.error}`; return; }
    load();
  });
  $('connect-yes').addEventListener('click', () => set(true));
  $('connect-later').addEventListener('click', async () => { await api.setSettings({ connectLater: true }); load(); });
  toggle.addEventListener('click', () => set(!connected));
  $('btn-settings').addEventListener('click', load);
  load();
})();

// Settings, Other agents: the ones on this computer that can be connected.
(() => {
  const { esc } = window.UI;
  const api = window.dock, el = document.getElementById('agent-list');
  const what = (a) => (a.error ? `Could not read its settings. ${a.error}`
    : !a.on ? 'Not connected. Only shown as running.'
    : (a.answers ? 'Connected. Its permission prompts can be answered here.' : 'Connected. Its permission prompts are shown here and answered in the terminal.') + (a.note ? ` ${a.note}.` : ''));
  function show(list, failed = {}) {
    el.innerHTML = list.map((a) => `<div class="agent-row"><div><b>${esc(a.name)}</b><p class="connect-state">${esc(failed[a.id] || what(a))}</p></div>
      <button class="btn" data-agent="${esc(a.id)}" data-on="${a.on ? '' : '1'}" type="button"${a.error ? ' disabled' : ''}>${a.on ? 'Disconnect' : 'Connect'}</button></div>`).join('')
      || '<p class="connect-state">Codex, Gemini CLI, Antigravity, Copilot CLI and OpenCode appear here when they are installed.</p>';
  }
  const load = async () => show(await api.connectAgents());
  el.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-agent]');
    if (!b) return;
    b.disabled = true;
    const r = await api.connectAgent(b.dataset.agent, !!b.dataset.on);
    show(r.list, r.ok ? {} : { [b.dataset.agent]: `Nothing was changed. ${r.error}` });
  });
  document.getElementById('btn-settings').addEventListener('click', load);
})();
