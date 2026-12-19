// The line: the five stripes leave the picture, cross the page, run down its right side
// and become the five download rows. Drawn from where things are on the page.
(() => {
  const five = (p) => { const s = getComputedStyle(document.documentElement); return [0, 1, 2, 3, 4].map((i) => s.getPropertyValue('--' + p + i).trim()); };
  // where each stripe leaves the bottom of the picture: [left, right] as a share of its width
  const EXIT = {
    wide: [[.3265, .3614], [.4039, .4384], [.4812, .5156], [.5584, .5929], [.6354, .6702]],
    small: [[.0204, .0902], [.1734, .2422], [.3262, .3943], [.4787, .5467], [.6311, .6993]],
  };
  const svg = document.getElementById('line'), main = document.querySelector('main'), scene = document.getElementById('scene');
  const css = (v) => { const p = document.createElement('i'); p.style.cssText = `position:absolute;width:${v}`; document.body.append(p); const w = p.getBoundingClientRect().width; p.remove(); return w; };
  function draw() {
    const COLORS = five('s'), FLOOR = five('f');   // FLOOR: as they look on the shiny floor, where the line picks them up
    const W = document.documentElement.clientWidth, o = main.getBoundingClientRect().top, small = matchMedia('(max-width: 900px)').matches;
    const b = css('var(--band)'), edge = small ? 12 : css('var(--edge)'), s = scene.getBoundingClientRect(), y0 = Math.round(s.bottom - o) - 1;
    const rows = [...document.querySelectorAll('.row')].map((r) => { const q = r.getBoundingClientRect(); return [q.top - o, q.bottom - o]; });
    const H = main.scrollHeight, railL = W - edge - 5 * b, gap = small ? 48 : W * .045; let d = '', g = '';
    // the line starts a little inside the picture and fades in, so no edge shows
    const fade = css('var(--fade)');
    svg.style.maskImage = svg.style.webkitMaskImage = `linear-gradient(transparent ${y0 - fade}px, #000 ${y0 - fade * .5}px)`;
    const turn = (n) => (small ? 14 : 20) + n * b;   // neighbouring edges share a radius, so no gaps open up
    for (let i = 0; i < 5; i++) {
      const L = railL + i * b, Rr = L + b, [t, bt] = rows[i], q1 = turn(i), q2 = turn(i + 1);
      // the run across: the leftmost stripe is the lowest
      const [a, c] = EXIT[small ? 'small' : 'wide'][i].map((x) => x * W), yT = y0 + gap + (4 - i) * b, yB = yT + b, r = gap * .95;
      // down from the floor, right, then down again into the rail
      const p = `M${a} ${y0 - fade}V${yB - r - b}Q${a} ${yB} ${a + r + b} ${yB}H${L - q1}Q${L} ${yB} ${L} ${yB + q1}`
        + down(L, Rr, t, bt, q1, q2)
        + `V${yT + q2}Q${Rr} ${yT} ${Rr - q2} ${yT}H${c + r}Q${c} ${yT} ${c} ${yT - r}V${y0 - fade}Z`;
      g += `<linearGradient id="f${i}" gradientUnits="userSpaceOnUse" x1="0" x2="0" y1="${y0}" y2="${y0 + gap * 1.6}"><stop stop-color="${FLOOR[i]}"/><stop offset="1" stop-color="${COLORS[i]}"/></linearGradient>`;
      d += `<path fill="url(#f${i})" d="${p}"/>`;
    }
    svg.setAttribute('width', W); svg.setAttribute('height', H); svg.setAttribute('viewBox', `0 0 ${W} ${H}`); svg.innerHTML = `<defs>${g}</defs>${d}`;
  }
  // down the rail, round the corner, out as a full-width row and back
  function down(L, Rr, t, bt, q1, q2) {
    const h = bt - t, r1 = Math.min(q1, h), r2 = Math.min(q2, h);
    return `V${t - r1}Q${L} ${t} ${L - r1} ${t}H0V${bt}H${Rr - r2}Q${Rr} ${bt} ${Rr} ${bt - r2}`;
  }
  new ResizeObserver(draw).observe(main);
  document.fonts.ready.then(draw);
  addEventListener('themechange', draw);

  // Answering the agent turns the light off.
  const go = document.getElementById('answer-it'), orb = document.getElementById('orb'), state = document.getElementById('state');
  const set = (done) => {
    scene.classList.toggle('answered', done);
    state.textContent = done ? 'Everyone is back at work' : 'One agent is waiting for you';
    go.textContent = done ? 'Show it again' : 'Answer it';
    orb.setAttribute('aria-label', done ? 'Make the agent wait again' : 'Answer the waiting agent');
  };
  for (const x of [go, orb]) x.addEventListener('click', () => set(!scene.classList.contains('answered')));
})();
