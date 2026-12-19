// Light or dark: follows the system until a choice is made with the button in the header.
(() => {
  const root = document.documentElement, system = matchMedia('(prefers-color-scheme: dark)');
  let chosen = null;
  try { chosen = localStorage.getItem('theme'); } catch { /* storage is off */ }
  const dark = () => (chosen ? chosen === 'dark' : system.matches);
  root.dataset.theme = dark() ? 'dark' : 'light';
  function apply() {
    const d = dark(), b = document.getElementById('theme');
    root.dataset.theme = d ? 'dark' : 'light';
    for (const s of document.querySelectorAll('source[data-dark]')) s.media = d ? s.dataset.dark : 'not all';
    b.hidden = false;
    b.textContent = d ? 'Light theme' : 'Dark theme';
    dispatchEvent(new Event('themechange'));
  }
  addEventListener('DOMContentLoaded', () => {
    apply();
    system.addEventListener('change', apply);
    document.getElementById('theme').addEventListener('click', () => {
      chosen = dark() ? 'light' : 'dark';
      try { localStorage.setItem('theme', chosen); } catch { /* storage is off */ }
      apply();
    });
  });
})();
