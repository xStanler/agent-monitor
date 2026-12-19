// Allow lets the stopped track run on.
(() => {
  const hero = document.getElementById('hero'), $ = (id) => document.getElementById(id);
  const set = (moving, text, focus) => {
    hero.classList.toggle('moving', moving);
    $('cmd').textContent = text;
    $('state').textContent = 'Landing page ' + text;
    for (const id of ['allow', 'deny']) $(id).setAttribute('tabindex', moving ? -1 : 0);
    $('again').setAttribute('tabindex', moving ? 0 : -1);
    if (document.activeElement && document.activeElement.closest('.tracks')) $(focus).focus({ preventScroll: true });
  };
  const on = (id, fn) => {
    $(id).addEventListener('click', fn);
    $(id).addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fn(); } });
  };
  on('allow', () => set(true, 'is running npm run deploy', 'again'));
  on('deny', () => set(true, 'carries on without deploying', 'again'));
  on('again', () => set(false, 'wants to run npm run deploy', 'allow'));
})();
