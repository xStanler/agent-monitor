'use strict';
// A reply to a background session (`claude --bg`), which has no terminal to type into: opens it with
// `claude attach` inside a hidden one (expect), types, presses Enter and leaves. The session keeps running.
const fs = require('fs');
const { run, findBin } = require('./common');

// The text and the program come through the environment, so neither is ever read as Tcl.
// Output is read all along: an unread terminal would block the program in it.
const SCRIPT = `
log_user 0
set stty_init "rows 50 cols 200"
spawn -noecho $env(AM_CLAUDE) attach $env(AM_ID)
proc drain {seconds} { set timeout $seconds; expect { -re .+ { exp_continue -continue_timer } eof { exit 2 } timeout {} } }
# Looked at again right before typing and before Enter: a prompt may have opened meanwhile.
proc ready {code} {
  global env
  set f [open $env(AM_FILE)]; set j [read $f]; close $f
  if {[string first "\\"sessionId\\":\\"$env(AM_SESSION)\\"" $j] < 0 || [string first {"status":"idle"} $j] < 0} { exit $code }
}
drain 4
ready 3
send -- $env(AM_TEXT)
drain 1
ready 4
send -- "\\r"
drain 2
`;
const WHY = 'Could not reach this background session. Open it to reply';

async function sendAttached({ id, file, sessionId, text }) {
  const bin = findBin('claude');
  if (!bin || !fs.existsSync('/usr/bin/expect')) return { ok: false, message: WHY };
  // Only into a session that is waiting for a prompt: at a permission prompt, typing would answer it.
  let s = null;
  try { s = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* gone */ }
  if (!s || s.sessionId !== sessionId || s.status !== 'idle') return { ok: false, message: 'Claude is not ready for a reply' };
  const env = { ...process.env, TERM: 'xterm-256color', AM_CLAUDE: bin, AM_ID: id, AM_FILE: file, AM_SESSION: sessionId, AM_TEXT: text.replace(/\n/g, ' ') };
  const r = await run('/usr/bin/expect', ['-c', SCRIPT], { env, timeout: 20000 });
  if (r.ok) return { ok: true, message: 'Sent' };
  if (r.code === 3) return { ok: false, message: 'Claude is not ready for a reply' };
  if (r.code === 4) return { ok: false, message: 'Typed the reply but did not press Enter. Open the session to check' };
  return { ok: false, message: WHY };
}

module.exports = { sendAttached };
