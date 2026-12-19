'use strict';
// "New session": an agent, a first message and a folder; it then opens in the user's terminal.
(() => {
  const $ = (id) => document.getElementById(id);
  const api = window.dock, dlg = $('new'), text = $('new-text'), dir = $('new-dir'), note = $('new-note'), start = $('new-start'), agent = $('new-agent');
  let agents = [];
  const choose = () => {
    const a = agents.find((x) => x.id === agent.value);
    text.disabled = !!a && !a.takesPrompt;
    text.placeholder = text.disabled ? `Write your first message in the terminal. ${a.name} can't take one from here` : 'What should the agent do?';
  };

  const add = (folder, first) => {
    let o = [...dir.options].find((x) => x.value === folder);
    if (!o) { o = new Option(folder, folder); first ? dir.prepend(o) : dir.append(o); }
    return o;
  };
  async function open() {
    if (dlg.open) return;
    note.textContent = '';
    dir.replaceChildren();
    const [folders, found] = await Promise.all([api.sessionFolders(), api.agents()]);
    folders.forEach((f) => add(f));
    agents = found.list;
    agent.replaceChildren(...agents.map((a) => new Option(a.name, a.id, false, a.id === found.last)));
    choose();
    if (!dlg.open) dlg.showModal();
    (text.disabled ? start : text).focus();
  }
  async function submit() {
    if (start.disabled) return;
    if (!dir.value) { note.textContent = 'Choose a folder first'; return; }
    start.disabled = true;
    note.textContent = '';
    let r;
    try { r = await api.startSession(dir.value, text.disabled ? '' : text.value, agent.value); } catch { r = { ok: false }; }
    start.disabled = false;
    if (r.ok) { text.value = ''; dlg.close(); } else note.textContent = r.message || 'Could not open the terminal';
  }

  agent.addEventListener('change', choose);
  $('btn-new').addEventListener('click', open);
  api.onSessionForm(open);
  $('new-cancel').addEventListener('click', () => dlg.close());   // the message stays for next time
  $('new-browse').addEventListener('click', async () => {
    const f = await api.browseFolder(dir.value);
    if (f) { add(f, true).selected = true; note.textContent = ''; }
  });
  $('new-form').addEventListener('submit', (e) => { e.preventDefault(); submit(); });
  text.addEventListener('keydown', (e) => {   // Enter sends, Shift+Enter adds a line
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); submit(); }
  });
})();
