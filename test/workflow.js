'use strict';
// A made-up Claude Code session with nested and looping subagents, written as the files Claude Code writes.
// Used by subagents.test.js. No agent is started.
const fs = require('node:fs'), path = require('node:path');
const SID = '11111111-2222-4333-8444-555555555555';

function workflow(dir) {
  const proj = path.join(dir, 'projects', 'demo'), subs = path.join(proj, SID, 'subagents');
  fs.mkdirSync(subs, { recursive: true });
  fs.mkdirSync(path.join(dir, 'sessions'), { recursive: true });
  const MIN = 60000, now = Date.now(), iso = (min) => new Date(now - min * MIN).toISOString();
  const touch = (f, min) => fs.utimesSync(f, new Date(now - min * MIN), new Date(now - min * MIN));
  const main = path.join(proj, SID + '.jsonl');
  const add = (f, min, ...rows) => { fs.appendFileSync(f, rows.map((r) => JSON.stringify({ ...r, timestamp: iso(min) }) + '\n').join('')); touch(f, min); };
  let n = 0;
  const msg = (content, stop_reason) => ({ type: 'assistant', message: { id: 'm' + ++n, model: 'claude-sonnet-5-5', content, stop_reason,
    usage: { input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 20000 + n * 900, cache_creation_input_tokens: 0 } } });
  const fileOf = (id) => path.join(subs, `agent-${id}.jsonl`), metaOf = (id) => path.join(subs, `agent-${id}.meta.json`);
  const w = {
    dir, main, SID,
    say: (f, min, text) => add(f, min, msg([{ type: 'text', text }], 'end_turn')),
    call: (f, min, name, input, id = 'toolu_x' + ++n) => add(f, min, msg([{ type: 'tool_use', id, name, input }], 'tool_use')),
    // starts a subagent: the call in the parent's transcript, then its own files
    start(id, min, description, parent, type = 'general-purpose') {
      w.call(parent ? fileOf(parent) : main, min, 'Agent', { description }, 'toolu_' + id);
      fs.writeFileSync(metaOf(id), JSON.stringify({ agentType: type, description, toolUseId: 'toolu_' + id, ...(parent ? { parentAgentId: parent } : {}), spawnDepth: parent ? 2 : 1, requestShape: 'background' }));
      add(fileOf(id), min, { type: 'user', message: { role: 'user', content: description } });
    },
    launched: (f, min, id) => add(f, min, { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_' + id, content: 'Started' }] } }),
    // how a finish looks: end of turn, mark in the meta file, notice to the session
    finish(id, min) {
      w.say(fileOf(id), min, 'Done');
      fs.writeFileSync(metaOf(id), JSON.stringify({ ...JSON.parse(fs.readFileSync(metaOf(id), 'utf8')), finished: true }));
      touch(metaOf(id), min);
      add(main, min, { type: 'queue-operation', operation: 'enqueue', content: `<task-notification>\n<tool-use-id>toolu_${id}</tool-use-id>\n<status>completed</status>` });
    },
    wake: (id, min, text) => add(fileOf(id), min, { type: 'user', isMeta: true, origin: { kind: 'coordinator' }, message: { role: 'user', content: 'The coordinator sent a message while you were working:\n' + text } }),
    // the same finish notice, delivered to the session later
    deliver: (id, min) => add(main, min, { type: 'queue-operation', operation: 'remove', content: `<task-notification>\n<tool-use-id>toolu_${id}</tool-use-id>\n<status>completed</status>` }),
    work: (id, min, tool, input) => w.call(fileOf(id), min, tool, input),
    fileOf, metaOf, touch,
  };
  add(main, 50, { type: 'user', message: { role: 'user', content: 'Build the shop' } });
  fs.writeFileSync(path.join(dir, 'sessions', process.pid + '.json'), JSON.stringify({ pid: process.pid, sessionId: SID, name: 'web-shop', cwd: dir, status: 'busy', startedAt: now - 50 * MIN, statusUpdatedAt: now - MIN }));

  // Started three in the background and ended its turn. One of them has a subagent too.
  w.start('back', 40, 'Build the backend'); w.launched(main, 40, 'back');
  for (const [id, text] of [['db', 'Write the database layer'], ['api', 'Write the API'], ['auth', 'Add sign in']]) { w.start(id, 30, text, 'back'); w.launched(w.fileOf('back'), 30, id); }
  w.say(w.fileOf('back'), 29, 'Waiting for them');
  w.work('db', 1, 'Edit', { file_path: '/x/schema.sql' });
  w.start('docs', 2, 'Look up the sign in docs', 'auth', 'Explore'); w.touch(w.fileOf('auth'), 15);
  w.work('docs', 0.2, 'WebFetch', { url: 'https://example.com' });
  w.work('api', 0.5, 'Bash', { command: 'npm test', description: 'Run the API tests' });
  // Waits for one subagent in the middle of its turn, silent for longer than a stuck agent may be.
  w.start('front', 25, 'Build the pages'); w.start('css', 24, 'Style the cart', 'front'); w.touch(w.fileOf('front'), 24);
  w.work('css', 0.3, 'Write', { file_path: '/x/cart.css' });
  // A loop: the writer finishes, the session sends it back with notes, twice. Its checker loops too.
  w.start('loop', 20, 'Write and fix the copy');
  w.start('check', 19, 'Check the copy', 'loop', 'reviewer');
  w.finish('check', 18); w.wake('check', 17, 'Again'); w.work('check', 0.4, 'Read', { file_path: '/x/copy.md' });
  w.finish('loop', 16); w.wake('loop', 15, 'Round two'); w.finish('loop', 10); w.wake('loop', 9, 'Round three'); w.deliver('loop', 8);
  w.work('loop', 0.5, 'Edit', { file_path: '/x/copy.md' });
  // Finished for good, but the one it started still runs.
  w.start('gone', 12, 'Set up the deploy'); w.start('left', 11, 'Watch the build', 'gone'); w.finish('gone', 10);
  w.work('left', 0.2, 'Bash', { command: 'gh run watch' });
  return w;
}
module.exports = { workflow, SID };
