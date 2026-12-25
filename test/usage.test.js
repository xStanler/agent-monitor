'use strict';
// Usage of the whole account for Home (src/usage.js): plan limits, cloud sessions' tokens, other computers' files.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { limitsFromApi, cloudEntries, mergeCloud, deviceFile, parseDeviceFile, combine, watchUsage } = require('../src/usage');

const at = (s) => new Date(s).getTime();   // local time, like the app's day keys
const now = at('2026-12-20T12:00:00');

test('plan limits: account-wide percentages with reset times; past or missing windows are dropped', () => {
  const j = {
    five_hour: { utilization: 89, utilization_precise: 88.2, resets_at: '2026-12-20T14:30:00Z' },
    seven_day: { utilization: 26, resets_at: '2026-12-27T14:00:00Z' },
  };
  const l = limitsFromApi(j, Date.parse('2026-12-20T12:00:00Z'));
  assert.deepStrictEqual([l.fiveHour.pct, l.fiveHour.resetsAt, l.sevenDay.pct, l.account], [88.2, Date.parse('2026-12-20T14:30:00Z'), 26, true]);
  assert.strictEqual(limitsFromApi(j, Date.parse('2026-12-21T00:00:00Z')).fiveHour, null);
  assert.strictEqual(limitsFromApi({ five_hour: null, seven_day: null }), null);
  assert.strictEqual(limitsFromApi('nope'), null);
});

test('cloud sessions: only cloud rows with usage count, and the newest totals of each are kept', () => {
  const usage = (o) => ({ input_tokens: 10, output_tokens: o, cache_read_tokens: 100, cache_write_tokens: 5, cost_usd: 1 });
  const rows = [
    { id: 'cse_a', environment_kind: 'anthropic_cloud', last_event_at: '2026-12-20T09:00:00', external_metadata: { usage: usage(20) } },
    { id: 'cse_b', environment_kind: 'bridge', last_event_at: '2026-12-20T09:00:00', external_metadata: { usage: usage(20) } },
    { id: 'cse_c', environment_kind: 'anthropic_cloud', last_event_at: '2026-12-20T09:00:00', external_metadata: {} },
    null,
  ];
  const [a, ...rest] = cloudEntries(rows);
  assert.strictEqual(rest.length, 0);
  assert.deepStrictEqual([a.id, a.total, a.output], ['cse_a', 135, 20]);
  let cache = mergeCloud({}, [a]);
  cache = mergeCloud(cache, cloudEntries([{ ...rows[0], last_event_at: '2026-12-20T10:00:00', external_metadata: { usage: usage(50) } }]));
  assert.strictEqual(cache.cse_a.output, 50);
  cache = mergeCloud(cache, cloudEntries([{ ...rows[0], last_event_at: '2026-12-20T08:00:00', external_metadata: { usage: usage(1) } }]));
  assert.strictEqual(cache.cse_a.output, 50, 'an older answer does not replace a newer one');
});

const days = (list) => list.map(([key, total, output = 0]) => ({ key, total, output }));
const history = {
  days: days([['2026-12-19', 100, 10], ['2026-12-20', 50, 5]]),
  allTime: { total: 1000, input: 300, output: 100, cacheRead: 600, sessions: 4, prompts: 9, subagents: 2, toolCalls: 30, toolErrors: 1, since: at('2026-11-01T10:00:00'),
    models: [{ model: 'claude-opus', total: 1000, output: 100 }] },
  dayTotals: { '2026-11-01': 850, '2026-12-19': 100, '2026-12-20': 50 },
  waits: { totalWaitMs: 1000, longestWaitMs: 800, count: 2 },
  projects: [{ project: '/private/path' }],
  sessions: [{ title: 'secret title' }],
};

test('device file: numbers only, with today taken from the live count, and it reads back', () => {
  const f = deviceFile({ deviceId: 'a1b2c3d4-0000', name: 'Desk', platform: 'win32', history, today: { key: '2026-12-20', total: 70, output: 7, input: 1 }, now });
  assert.deepStrictEqual(f.days, days([['2026-12-19', 100, 10], ['2026-12-20', 70, 7]]));
  assert.strictEqual(f.allTime.sessions, 4);
  const text = JSON.stringify(f);
  assert.ok(!text.includes('/private/path') && !text.includes('secret title'), 'no folder names or titles leave this computer');
  assert.deepStrictEqual(parseDeviceFile(JSON.parse(text)), f);
  assert.strictEqual(parseDeviceFile({ ...f, deviceId: '../x' }), null);
  assert.strictEqual(parseDeviceFile({ ...f, v: 99 }), null);
  assert.strictEqual(parseDeviceFile(null), null);
});

test('combine: per-day totals add this computer, the others and the cloud; all time adds everything once', () => {
  const here = { days: history.days, today: { key: '2026-12-20', total: 60, output: 6 }, history };
  const other = parseDeviceFile(deviceFile({ deviceId: 'ffff0000-1111', name: 'Desk', platform: 'win32',
    history: { ...history, days: days([['2026-12-18', 999], ['2026-12-19', 200, 20], ['2026-12-20', 300, 30]]), dayTotals: { '2026-12-19': 200, '2026-12-20': 300 } }, now }));
  const cloud = mergeCloud({}, [{ id: 'c1', ts: at('2026-12-20T09:00:00'), input: 1, output: 4, cacheRead: 5, cacheWrite: 0, total: 10 },
    { id: 'c2', ts: at('2026-12-19T09:00:00'), input: 0, output: 1, cacheRead: 0, cacheWrite: 0, total: 1 }]);
  const r = combine({ here, devices: [other], cloud });

  assert.deepStrictEqual(r.days.map((d) => [d.key, d.total, d.output]), [['2026-12-19', 301, 31], ['2026-12-20', 370, 40]]);
  assert.deepStrictEqual(r.today.parts, { here: { total: 60, output: 6 }, others: { total: 300, output: 30 }, cloud: { total: 10, output: 4 } });
  assert.deepStrictEqual(r.sources.map((x) => [x.kind, x.today, x.days]), [['here', 60, 160], ['other', 300, 500], ['cloud', 10, 11]]);
  assert.strictEqual(r.sources[1].name, 'Desk');

  const a = r.allTime;
  assert.deepStrictEqual([a.total, a.sessions, a.toolCalls, a.output], [1000 + 1000 + 11, 4 + 4 + 2, 60, 205]);
  assert.strictEqual(a.models[0].total, 2000);
  assert.deepStrictEqual(a.busiestDay, { key: '2026-11-01', total: 850 });
  assert.strictEqual(a.activeDays, 3);
  assert.strictEqual(a.dayTotals['2026-12-20'], 50 + 300 + 10);
  assert.deepStrictEqual(a.waits, { totalWaitMs: 2000, longestWaitMs: 800, count: 4 });
});

test('combine: alone, it is this computer only', () => {
  const r = combine({ here: { days: history.days, today: { key: '2026-12-20', total: 60, output: 6 }, history: null } });
  assert.deepStrictEqual(r.sources.map((x) => x.kind), ['here']);
  assert.strictEqual(r.today.total, 60);
  assert.strictEqual(r.allTime, null);
});

test('shared folder: writes its own file, reads the others, ignores strangers and itself', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'am-usage-'));
  const sub = path.join(dir, 'agent-monitor-usage');
  const other = deviceFile({ deviceId: 'bbbb2222-3333', name: 'Desk', platform: 'win32', history, now });
  fs.mkdirSync(sub);
  fs.writeFileSync(path.join(sub, 'bbbb2222-3333.json'), JSON.stringify(other));
  fs.writeFileSync(path.join(sub, 'renamed.json'), JSON.stringify(other));   // name does not match its id
  fs.writeFileSync(path.join(sub, 'junk.json'), '{');
  const settings = { accountUsage: false, usageSyncDir: dir, deviceId: 'aaaa1111-2222' };
  const w = watchUsage({ getSettings: () => settings, readSignIn: async () => null, headers: () => ({}), cachePath: path.join(dir, 'cloud.json'),
    onChange() {}, name: 'Laptop', platform: 'darwin' });
  try {
    await w.sync(history, { key: '2026-12-20', total: 70, output: 7 });
    const mine = JSON.parse(fs.readFileSync(path.join(sub, 'aaaa1111-2222.json'), 'utf8'));
    assert.strictEqual(mine.name, 'Laptop');
    assert.deepStrictEqual(w.devices().map((d) => d.deviceId), ['bbbb2222-3333']);
    assert.strictEqual(w.cloud(), null, 'account reading is off');
    settings.usageSyncDir = '';
    assert.deepStrictEqual(w.devices(), []);
  } finally { w.stop(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('combine: a day the history does not have yet still adds up, and an empty cloud is no source', () => {
  const r = combine({ here: { days: history.days, today: { key: '2026-12-21', total: 7, output: 1 }, history: null }, cloud: {} });
  assert.deepStrictEqual([r.today.total, r.today.output], [7, 1]);
  assert.deepStrictEqual(r.sources.map((x) => x.kind), ['here']);
});
