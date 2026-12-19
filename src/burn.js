'use strict';
// Burn rate and 5-hour block tracking.
//
// How to feed it (collector side):
//   const burn = new BurnMeter();
//   - In Transcript.handle(), whenever an assistant usage is counted (or its streamed
//     update changes the count), call burn.add(ts, deltaTokens) with the *delta* that was
//     added to the totals (new usage total minus previous usage total for that message id).
//     Use the same token definition as the UI (input + output + cacheRead + cacheWrite),
//     or pass output-only if you want an "output burn" meter instead - just be consistent.
//   - Historic usage read on the first scan is fine to add too; events older than 10 h are dropped.
//   - If plan limits are known (statusline rate_limits), call burn.samplePct(ts, pct, resetsAt)
//     whenever a new value arrives, then snapshot(now, { fiveHour: { pct, resetsAt } }).
//   - In build(): const b = burn.snapshot(Date.now(), limits);
//
// Block rules (ccusage style): a block starts at the first event floored to the hour and lasts
// 5 hours; the next event at or after the block end starts a new block.

const HOUR = 3600000;
const BLOCK_MS = 5 * HOUR;
const KEEP_MS = 10 * HOUR;
const RATE_WINDOW_MS = 15 * 60000;
const PCT_WINDOW_MS = 90 * 60000;

const floorHour = (ts) => Math.floor(ts / HOUR) * HOUR;

class BurnMeter {
  constructor() {
    this.events = [];   // [ts, tokens], kept sorted by ts
    this.pct = [];      // [ts, pct] samples of the 5-hour limit usage
    this.resetsAt = null;
  }

  add(ts, tokens) {
    if (!ts || !tokens) return;
    const ev = this.events;
    if (!ev.length || ev[ev.length - 1][0] <= ts) ev.push([ts, tokens]);
    else {
      let i = ev.length - 1;
      while (i > 0 && ev[i - 1][0] > ts) i--;
      ev.splice(i, 0, [ts, tokens]);
    }
    this.prune(Math.max(ts, Date.now()));
  }

  samplePct(ts, pct, resetsAt) {
    if (!Number.isFinite(pct)) return;
    if (resetsAt && resetsAt !== this.resetsAt) { this.pct = []; this.resetsAt = resetsAt; } // new window
    const last = this.pct[this.pct.length - 1];
    if (last && last[1] === pct) return;
    this.pct.push([ts, pct]);
    const cut = ts - PCT_WINDOW_MS;
    while (this.pct.length > 2 && this.pct[0][0] < cut) this.pct.shift();
  }

  prune(now) {
    const cut = now - KEEP_MS;
    let i = 0;
    while (i < this.events.length && this.events[i][0] < cut) i++;
    if (i) this.events.splice(0, i);
  }

  snapshot(now = Date.now(), limits = null) {
    this.prune(now);
    let blockStart = null, blockTokens = 0;
    for (const [ts, tok] of this.events) {
      if (blockStart === null || ts >= blockStart + BLOCK_MS) { blockStart = floorHour(ts); blockTokens = 0; }
      blockTokens += tok;
    }
    const active = blockStart !== null && now < blockStart + BLOCK_MS;
    let recent = 0;
    for (let i = this.events.length - 1; i >= 0 && this.events[i][0] >= now - RATE_WINDOW_MS; i--) recent += this.events[i][1];

    const fh = limits && limits.fiveHour;
    if (fh && Number.isFinite(fh.pct)) this.samplePct(now, fh.pct, fh.resetsAt || null);
    const proj = this.projectLimit(now, fh);

    return {
      tokensPerMin: Math.round(recent / (RATE_WINDOW_MS / 60000)),
      blockStart: active ? blockStart : null,
      blockTokens: active ? blockTokens : 0,
      blockEndsAt: active ? blockStart + BLOCK_MS : null,
      pctPerHour: proj.pctPerHour,
      projectedLimitAt: proj.at,
    };
  }

  // Least-squares slope of pct over time; projects when pct reaches 100.
  // Returns null when there are fewer than 2 samples spanning 5+ minutes, the trend is flat,
  // or the limit would only be hit after the window resets.
  projectLimit(now, fh) {
    const s = this.pct;
    if (!fh || s.length < 2 || s[s.length - 1][0] - s[0][0] < 5 * 60000) return { at: null, pctPerHour: null };
    const n = s.length;
    let mx = 0, my = 0;
    for (const [t, p] of s) { mx += t; my += p; }
    mx /= n; my /= n;
    let num = 0, den = 0;
    for (const [t, p] of s) { num += (t - mx) * (p - my); den += (t - mx) ** 2; }
    const slope = den ? num / den : 0; // pct per ms
    const pctPerHour = Math.round(slope * HOUR * 10) / 10;
    if (slope <= 0) return { at: null, pctPerHour };
    const cur = s[n - 1][1];
    const at = Math.round(now + (100 - cur) / slope);
    const reset = fh.resetsAt || this.resetsAt;
    if (reset && at >= reset) return { at: null, pctPerHour };
    return { at, pctPerHour };
  }
}

module.exports = { BurnMeter, BLOCK_MS };
