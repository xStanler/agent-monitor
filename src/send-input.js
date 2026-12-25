'use strict';
// Types a short reply into the terminal of an already running Claude Code session and
// presses Enter. Opens no window and changes no focus: the helper attaches to the
// session's console and writes key events into its input buffer.
// macOS and Linux: types only through a route that names the exact pane, tab or window
// (tmux, kitty, WezTerm, iTerm2, Terminal, Ghostty); otherwise nothing is sent.
const { spawn } = require('child_process');
const os = require('os');
const path = require('path');
const { sendPosix } = require('./platform/send');
const { sendAttached } = require('./platform/attach');

const SCRIPT = path.join(__dirname, 'send-input.ps1').replace(/app\.asar(?=[\\/])/, 'app.asar.unpacked');   // PowerShell can't read inside the packaged app's archive
const MAX_CHARS = 4000;
const TIMEOUT_MS = 12000;
const WRITE_DEADLINE_MS = 10000; // the helper won't start typing after this, so a timeout can't cut it off

const inFlight = new Set();

/** Leaves only printable text and "\n". Nothing that is left can act as a key press. */
function cleanText(text) {
  return String(text ?? '')
    .replace(/\r\n?|[\u2028\u2029]/g, '\n')
    .replace(/\t/g, ' ') // Tab accepts suggestions
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g, '')
    .replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '') // lone surrogates
    .trim();
}

/**
 * Some endings change what Enter does in Claude Code: "\" turns it into a line break, an open
 * "@file" or "/command" suggestion list takes it, and a single key such as "?" or "1" can be
 * a shortcut. A trailing space avoids all of these.
 */
function needsTrailingSpace(text) {
  return text.length === 1 || /\\$/.test(text) || /(^|\s)@\S*$/.test(text) || /^\/\S*$/.test(text);
}

/**
 * @param {{ pid: number, sessionId: string, text: string, jobId?: string }} opts  jobId: a background session
 * @returns {Promise<{ ok: boolean, message: string }>} never rejects
 */
async function sendInput(opts) {
  const fail = (message) => ({ ok: false, message });
  let pid;
  let claimed = false;
  try {
    const { sessionId, text } = opts || {};
    pid = opts && opts.pid;
    const posix = process.platform === 'darwin' || process.platform === 'linux';
    if (!posix && process.platform !== 'win32') return fail('Not supported on this system');
    if (!Number.isInteger(pid) || pid <= 0) return fail('No process id for this agent');
    if (typeof sessionId !== 'string' || !sessionId) return fail('No session id for this agent');
    const clean = cleanText(text);
    if (!clean) return fail('Nothing to send');
    if (clean.length > MAX_CHARS) return fail(`Too long: ${clean.length} characters, the limit is ${MAX_CHARS}`);
    if (inFlight.has(pid)) return fail('Still sending the previous reply');
    inFlight.add(pid);
    claimed = true;

    const configDir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
    const request = {
      pid,
      sessionId,
      file: path.join(configDir, 'sessions', `${pid}.json`),
      text: clean + (needsTrailingSpace(clean) ? ' ' : ''),
      deadline: Date.now() + WRITE_DEADLINE_MS,
    };
    if (opts.jobId) {
      if (!posix) return fail('Open this background session to reply');
      if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(opts.jobId)) return fail('No job id for this agent');
      return await sendAttached({ ...request, id: opts.jobId });
    }
    return posix ? await sendPosix(request) : await runHelper(request);
  } catch (e) {
    return fail(String((e && e.message) || e).slice(0, 300));
  } finally {
    if (claimed) inFlight.delete(pid);
  }
}

function runHelper(request) {
  return new Promise((resolve) => {
    const child = spawn('powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT],
      { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    const done = (result) => { clearTimeout(timer); resolve(result); };
    const timer = setTimeout(() => {
      child.kill();
      done({ ok: false, message: 'Timed out; check the terminal before sending again' });
    }, TIMEOUT_MS);
    child.stdout.setEncoding('utf8').on('data', (d) => { out += d; });
    child.stderr.setEncoding('utf8').on('data', (d) => { err += d; });
    child.on('error', (e) => done({ ok: false, message: e.message }));
    child.on('close', () => {
      const line = out.split(/\r?\n/).filter((l) => l.startsWith('{')).pop();
      try {
        const r = JSON.parse(line);
        done({ ok: r.ok === true, message: String(r.message) });
      } catch {
        done({ ok: false, message: (err.trim() || 'The helper gave no answer').slice(0, 300) });
      }
    });
    child.stdin.on('error', () => {}); // helper died early; 'close' reports it
    // UTF-8 JSON in base64: pure ASCII, so PowerShell 5.1's stdin code page can't damage it.
    child.stdin.end(Buffer.from(JSON.stringify(request), 'utf8').toString('base64') + '\n');
  });
}

module.exports = { sendInput, cleanText };
