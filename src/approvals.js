'use strict';
// Local HTTP endpoint that the PermissionRequest hook (hooks/permission-request.js) and the hooks of other
// agents (hooks/agent-hook.js, hooks/opencode-plugin.mjs) talk to. POST /event only reports what an agent does.
// Each hook call is one long-held POST /permission; it is answered when the user decides in the
// app, when waitSeconds runs out ('terminal'), or dropped when the hook goes away.
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { EventEmitter } = require('events');

const MAX_BODY = 1024 * 1024;

function clip(s, n = 120) {
  s = String(s ?? '').replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

function summarize(toolName, input) {
  if (!input || typeof input !== 'object') return '';
  switch (toolName) {
    case 'Bash': case 'PowerShell': return clip(input.command || input.description);
    case 'Read': case 'Edit': case 'Write': case 'MultiEdit': case 'NotebookEdit': return clip(input.file_path || input.notebook_path);
    case 'WebFetch': return clip(input.url);
    case 'WebSearch': return clip(input.query);
    case 'Grep': case 'Glob': return clip(input.pattern);
    case 'Agent': case 'Task': return clip(input.description || input.prompt);
    default: {
      const v = Object.values(input).find((x) => typeof x === 'string');
      return v ? clip(v) : '';
    }
  }
}

// The complete request, so nobody approves something that was cut off in the one-line summary.
function fullText(toolName, input) {
  if (!input || typeof input !== 'object') return '';
  const s = (toolName === 'Bash' || toolName === 'PowerShell') && input.command
    ? String(input.command)
    : Object.entries(input).map(([k, v]) => `${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`).join('\n');
  return s.length > 8000 ? s.slice(0, 8000) + `\n… ${s.length - 8000} more characters, open the terminal to see them` : s;
}

class ApprovalServer extends EventEmitter {
  constructor({ configDir } = {}) {
    super();
    this.configDir = configDir || process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
    this.file = path.join(this.configDir, 'agent-dock', 'server.json');
    this.pending = new Map(); // id -> { info, res, timer }
    this.server = null;
    this.token = null;
    this.port = 0;
    this.waitSeconds = 90;
    this.onReport = null;   // async (report) => {}: what agents other than Claude Code say about themselves
  }

  start({ waitSeconds = 90 } = {}) {
    if (this.server) return Promise.resolve(this.port);
    this.waitSeconds = waitSeconds;
    this.token = crypto.randomBytes(24).toString('hex');
    this.server = http.createServer((req, res) => this._handle(req, res));
    return new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(0, '127.0.0.1', () => {
        this.port = this.server.address().port;
        this._writeServerFile();
        resolve(this.port);
      });
    });
  }

  setWaitSeconds(s) {
    this.waitSeconds = Math.max(5, Number(s) || 90);
    if (this.server) this._writeServerFile();
  }

  stop() {
    for (const id of [...this.pending.keys()]) this._finish(id, { decision: 'terminal' });
    try {
      const cur = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (cur.token === this.token) fs.unlinkSync(this.file);
    } catch { /* already gone */ }
    if (this.server) this.server.close();
    this.server = null;
  }

  list() {
    return [...this.pending.values()].map((p) => p.info).sort((a, b) => a.createdAt - b.createdAt);
  }

  // decision: 'allow' | 'allow-always' | 'deny' | 'terminal' | 'answer' (message = { question: answer })
  decide(id, decision, message) {
    const p = this.pending.get(id);
    if (!p) return false;
    if (p.info.questions) {
      // A question can't simply be allowed: it needs an answer for every item.
      const given = message && typeof message === 'object' ? message : {};
      const answers = {};
      for (const q of p.info.questions) if (typeof given[q.question] === 'string' && given[q.question].trim()) answers[q.question] = given[q.question].trim();
      if (decision === 'answer') {
        if (Object.keys(answers).length !== p.info.questions.length) return false;
        return this._finish(id, { decision: 'allow', updatedInput: { ...p.info.input, answers } });
      }
      return this._finish(id, { decision: 'terminal' });
    }
    if (decision === 'allow') return this._finish(id, { decision: 'allow' });
    if (decision === 'allow-always') {
      return this._finish(id, { decision: 'allow', updatedPermissions: p.suggestions || [] });
    }
    if (decision === 'deny') return this._finish(id, { decision: 'deny', message: message || 'Denied from Agent Monitor.' });
    return this._finish(id, { decision: 'terminal' });
  }

  _writeServerFile() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = this.file + '.' + process.pid + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ port: this.port, token: this.token, pid: process.pid, waitSeconds: this.waitSeconds }));
    fs.renameSync(tmp, this.file);
  }

  _finish(id, result) {
    const p = this.pending.get(id);
    if (!p) return false;
    this.pending.delete(id);
    clearTimeout(p.timer);
    if (!p.res.writableEnded && !p.res.destroyed) {
      p.res.writeHead(200, { 'content-type': 'application/json' });
      p.res.end(JSON.stringify(result));
    }
    this.emit('change', this.list());
    return true;
  }

  _handle(req, res) {
    const token = req.headers['x-agent-dock-token'];
    const ok = typeof token === 'string' && token.length === this.token.length &&
      crypto.timingSafeEqual(Buffer.from(token), Buffer.from(this.token));
    if (!ok) { res.writeHead(403).end(); return; }
    if (req.method !== 'POST' || !['/permission', '/event'].includes(req.url)) { res.writeHead(404).end(); return; }

    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) { res.writeHead(413).end(); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (res.writableEnded) return;
      let body;
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { res.writeHead(400).end(); return; }
      const done = () => { if (!res.writableEnded && !res.destroyed) res.writeHead(200, { 'content-type': 'application/json' }).end('{}'); };
      if (req.url === '/event') { Promise.resolve(this.onReport?.(body)).then(done, done); return; }
      if (body.agent && this.onReport) Promise.resolve(this.onReport({ agent: body.agent, event: body.event, at: body.at, pid: body.pid, payload: body })).catch(() => {});
      const id = crypto.randomUUID();
      const info = {
        id,
        agent: body.agent || 'claude',
        sessionId: body.session_id || null,
        agentId: body.agent_id || null,
        agentType: body.agent_type || null,
        cwd: body.cwd || '',
        toolName: body.tool_name || 'Unknown',
        summary: summarize(body.tool_name, body.tool_input),
        input: body.tool_input || {},
        full: fullText(body.tool_name, body.tool_input),
        questions: body.tool_name === 'AskUserQuestion' && body.tool_input?.questions?.length ? body.tool_input.questions : null,
        canAllowAlways: Array.isArray(body.permission_suggestions) && body.permission_suggestions.length > 0,
        createdAt: Date.now(),
        expiresAt: body.open ? null : Date.now() + this.waitSeconds * 1000,   // open: the agent shows its own prompt at the same time
      };
      const timer = body.open ? null : setTimeout(() => this._finish(id, { decision: 'terminal' }), this.waitSeconds * 1000);
      this.pending.set(id, { info, res, timer, suggestions: body.permission_suggestions });
      // The hook went away (killed, timed out, or the prompt was handled elsewhere): drop it.
      res.on('close', () => {
        if (this.pending.has(id)) {
          clearTimeout(timer);
          this.pending.delete(id);
          this.emit('change', this.list());
        }
      });
      this.emit('change', this.list());
      this.emit('request', info);
    });
  }
}

module.exports = { ApprovalServer, summarize, clip };
