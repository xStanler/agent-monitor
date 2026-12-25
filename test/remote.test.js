'use strict';
// Background sessions from `claude agents --json`, cloud and Remote Control sessions from claude.ai (src/remote.js).
const test = require('node:test');
const assert = require('node:assert');
const { backgroundFromRows, cloudFromRows, withoutLocal, openTarget } = require('../src/remote');
const { islandRects } = require('../src/island');

const now = Date.parse('2026-12-20T12:00:00Z');

test('background sessions: waiting ones need you, stale ones no longer do, a day-old one is gone, odd ids are dropped', () => {
  const job = (mtime) => () => ({ mtime, needs: 'Check the console' });
  const rows = [{ id: 'job1a2b3', kind: 'background', sessionId: 's1', state: 'blocked', startedAt: 1 },
    { id: 'abc', kind: 'interactive', sessionId: 's2', pid: 5 }, { id: 'x; rm -rf', kind: 'background', sessionId: 's3' }];
  const [fresh] = backgroundFromRows(rows, now, job(now - 60e3));
  assert.deepStrictEqual([fresh.jobId, fresh.status, fresh.stale, fresh.needs], ['job1a2b3', 'waiting', false, 'Check the console']);
  assert.strictEqual(backgroundFromRows(rows, now, job(now - 13 * 3600e3))[0].status, 'idle');
  assert.strictEqual(backgroundFromRows(rows, now, job(now - 25 * 3600e3)).length, 0);
  assert.strictEqual(backgroundFromRows(rows, now, job(now)).length, 1);
});

test('cloud sessions: only active ones from the last day, not from this computer, with a claude.ai link', () => {
  const at = new Date(now - 60e3).toISOString();
  const rows = [
    { id: 'cse_01A', status: 'active', status_bucket: 'blocked', environment_kind: 'anthropic_cloud', last_event_at: at, title: 'Widget', tags: [],
      external_metadata: { context_usage: { used_tokens: 100, max_tokens: 400 } } },
    { id: 'cse_01B', status: 'active', status_bucket: 'working', environment_kind: 'bridge', connection_status: 'disconnected', last_event_at: at, tags: ['machine-id:other'] },
    { id: 'cse_01C', status: 'active', status_bucket: 'working', tags: ['machine-id:me'] },
    { id: 'cse_01D', status: 'archived', status_bucket: 'completed', tags: [] },
    { id: 'cse_01E', status: 'active', status_bucket: 'blocked', last_event_at: new Date(now - 25 * 3600e3).toISOString(), tags: [] },
  ];
  const [a, b, ...rest] = cloudFromRows(rows, 'me', now);
  assert.strictEqual(rest.length, 0);
  assert.deepStrictEqual([a.place, a.state.kind, a.url, a.context.pct], ['Cloud', 'input', 'https://claude.ai/code/session_01A', 25]);
  assert.deepStrictEqual([b.place, b.state.kind, b.state.detail], ['Other computer', 'working', 'its computer is offline']);
});

test('background sessions: a working one stays listed however old its state file is', () => {
  const rows = [{ id: 'job1a2b3', kind: 'background', sessionId: 's1', state: 'working', startedAt: 1 }];
  assert.strictEqual(backgroundFromRows(rows, now, () => ({ mtime: now - 30 * 86400e3 }))[0].status, 'busy');
  assert.strictEqual(backgroundFromRows(rows, now, () => null)[0].status, 'busy');   // no state file: startedAt only
  assert.strictEqual(backgroundFromRows([{ ...rows[0], id: '-help' }], now, () => null).length, 0);
});

test('cloud sessions running on this computer are not listed twice', () => {
  const cloud = [{ id: 'cse_01A' }, { id: 'cse_01B' }];
  const local = [{ bridge: 'session_01A' }, { bridge: null }];
  assert.deepStrictEqual(withoutLocal(cloud, local).map((s) => s.id), ['cse_01B']);
});

test('clicking a session: claude.ai links go to the browser, background ones to claude attach, nothing else', () => {
  assert.deepStrictEqual(openTarget({ url: 'https://claude.ai/code/session_01A' }), { url: 'https://claude.ai/code/session_01A' });
  assert.deepStrictEqual(openTarget({ url: 'https://evil.example/code/session_01A' }), {});
  assert.deepStrictEqual(openTarget({ url: 'file:///etc/passwd' }), {});
  assert.deepStrictEqual(openTarget({ jobId: 'job1a2b3' }), { attach: 'job1a2b3' });
  assert.deepStrictEqual(openTarget({ jobId: 'x; rm -rf ~' }), {});
  assert.deepStrictEqual(openTarget({ jobId: '--help' }), {});
  assert.deepStrictEqual(openTarget({ pid: 5 }), {});
});

test('island: one wing right of the notch while agents are listed and there is room, hover over all of it', () => {
  const display = { x: 0, y: 0, width: 1470, height: 956 };
  const notch = { top: 32, x: 646, width: 179 };
  const base = { display, notch, dockWidth: 340, contentH: 300, maxH: 520 };
  const empty = islandRects({ ...base, sessions: 0 });
  assert.deepStrictEqual(empty.collapsed, { x: 646, y: 0, width: 179, height: 32 });
  const busy = islandRects({ ...base, sessions: 3, barX: 971 });
  assert.deepStrictEqual([busy.collapsed.width, busy.collapsed.x], [179 + 64, 646]);
  assert.deepStrictEqual(busy.hot, busy.collapsed);
  assert.strictEqual(islandRects({ ...base, sessions: 3, barX: 850 }).collapsed.width, 179);   // another app's icon is there
  assert.deepStrictEqual([busy.open.y, busy.open.width, busy.open.height], [0, 380, 300]);
  const right = islandRects({ ...base, display: { ...display, x: 1470 }, sessions: 1 });
  assert.strictEqual(right.hot.x, 1470 + 646);   // a main screen placed right of another one
});
