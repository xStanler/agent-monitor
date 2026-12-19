// Points the download links at the files of the newest GitHub release.
// Without JavaScript, or when GitHub can't be reached, every link opens the releases page.
(() => {
  const FILES = {
    win: [/Setup.*\.exe$/i, 'Windows'], 'mac-arm': [/arm64\.dmg$/i, 'macOS'], 'mac-x64': [/x64\.dmg$/i, 'macOS'],
    deb: [/\.deb$/i, 'Linux'], appimage: [/\.AppImage$/i, 'Linux'],
  };
  const ua = navigator.userAgent, p = (navigator.userAgentData && navigator.userAgentData.platform) || '';
  const phone = /android|iphone|ipad|mobile/i.test(ua) || (/mac/i.test(ua) && navigator.maxTouchPoints > 1);
  const os = phone ? null : /win/i.test(p || ua) ? 'win' : /mac/i.test(p || ua) ? 'mac-arm' : /linux|x11/i.test(p || ua) ? 'deb' : null;
  const main = document.querySelector('[data-dl-main]');
  if (os) main.textContent = 'Download for ' + FILES[os][1];
  // Macs come with two kinds of chip and a browser can't tell which, so they choose from the list.
  const direct = os && os !== 'mac-arm';
  const get = (url) => fetch(url).then((r) => (r.ok ? r.json() : Promise.reject(r.status)));
  // release.json is written when the site is deployed. GitHub's API is limited per network, so it only stands in.
  get(new URL('release.json', document.currentScript.src)).catch(() => get('https://api.github.com/repos/xStanler/agent-monitor/releases/latest')).then((rel) => {
    for (const a of document.querySelectorAll('[data-dl]')) {
      const f = rel.assets.find((x) => FILES[a.dataset.dl][0].test(x.name));
      if (!f) continue;
      a.href = f.browser_download_url;
      const s = a.querySelector('[data-size]');
      if (s) s.textContent = Math.round(f.size / 1048576) + ' MB';
      if (direct && a.dataset.dl === os) main.href = f.browser_download_url;
    }
    for (const v of document.querySelectorAll('[data-version]')) v.textContent = 'Version ' + rel.tag_name.replace(/^v/, '');
  }).catch((status) => {
    if (status === 404) for (const v of document.querySelectorAll('[data-version]')) v.textContent = 'The first version is not out yet.';
  });
})();

for (const b of document.querySelectorAll('[data-copy]')) b.addEventListener('click', async () => {
  const code = b.parentElement.querySelector('code');
  try { await navigator.clipboard.writeText(code.textContent); b.textContent = 'Copied'; }
  catch { getSelection().selectAllChildren(code); b.textContent = 'Press Ctrl+C'; }   // selected, ready to copy by hand
  setTimeout(() => { b.textContent = 'Copy'; }, 2000);
});
// The button in the corner steps aside once the downloads are on the screen.
new IntersectionObserver(([e]) => document.querySelector('.get').classList.toggle('away', e.isIntersecting), { rootMargin: '0px 0px -30%' }).observe(document.getElementById('download'));
// On a phone it waits until the first screen, which has its own download button, is gone.
new IntersectionObserver(([e]) => document.querySelector('.get').classList.toggle('start', e.isIntersecting)).observe(document.querySelector('.hero'));
