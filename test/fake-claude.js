'use strict';
// Stands in for Claude Code in a terminal: registers a session file and records every key it receives.
//   node fake-claude.js <config dir> <output file>
const fs = require('fs'), path = require('path');
const [, , config, out] = process.argv;
const file = path.join(config, 'sessions', process.pid + '.json');
fs.mkdirSync(path.dirname(file), { recursive: true });
process.stdout.write('\x1b]0;Claude Code\x07\x1b[?2004hfake claude\n');
if (process.stdin.isTTY) process.stdin.setRawMode(true);
process.stdin.on('data', (d) => fs.appendFileSync(out, JSON.stringify(d.toString()) + '\n'));
fs.writeFileSync(file, JSON.stringify({ pid: process.pid, sessionId: 'test-session', status: 'idle', cwd: process.cwd(), startedAt: Date.now() }));
setTimeout(() => process.exit(0), 90000);
