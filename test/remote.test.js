'use strict';
// Background sessions from `claude agents --json`, cloud and Remote Control sessions from claude.ai (src/remote.js).
const test = require('node:test');
const assert = require('node:assert');
const { backgroundFromRows, cloudFromRows } = require('../src/remote');

const now = Date.parse('2026-12-20T12:00:00Z');

test('background sessions: waiting ones need you, stale ones no longer do, a day-old one is gone, odd ids are dropped', () => {
  const job = (mtime) => () => ({ mtime, needs: 'Check the console' });
  const rows = [{ id: 'c05ad327', kind: 'background', sessionId: 's1', state: 'blocked', startedAt: 1 },
    { id: 'abc', kind: 'interactive', sessionId: 's2', pid: 5 }, { id: 'x; rm -rf', kind: 'background', sessionId: 's3' }];
  const [fresh] = backgroundFromRows(rows, now, job(now - 60e3));
  assert.deepStrictEqual([fresh.jobId, fresh.status, fresh.stale, fresh.needs], ['c05ad327', 'waiting', false, 'Check the console']);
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
