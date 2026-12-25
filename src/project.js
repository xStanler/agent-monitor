'use strict';
// Which repository a folder belongs to: its main folder, the same for all its worktrees. null outside git.
const fs = require('fs');
const path = require('path');

const cache = new Map();   // cwd -> root | null

function find(cwd) {
  for (let dir = cwd; ; dir = path.dirname(dir)) {
    const dot = path.join(dir, '.git');
    try {
      if (fs.statSync(dot).isDirectory()) return dir;
      // A worktree's .git is a file: "gitdir: <main>/.git/worktrees/<name>". Submodules stay their own.
      const gitdir = path.resolve(dir, fs.readFileSync(dot, 'utf8').replace(/^gitdir:\s*/, '').trim());
      const m = /^(.*)[\\/]\.git[\\/]worktrees[\\/][^\\/]+$/.exec(gitdir);
      return m ? m[1] : dir;
    } catch { /* no .git here */ }
    if (path.dirname(dir) === dir) return null;
  }
}

function projectOf(cwd) {
  if (!cwd || !path.isAbsolute(cwd)) return null;
  if (!cache.has(cwd)) cache.set(cwd, find(cwd));
  return cache.get(cwd);
}

// Sets `lead` on each Claude Code background session: the id of the session with a terminal in the same
// repository, the oldest one if there are several. Without one they stay on their own.
function assignLeads(sessions) {
  const claude = sessions.filter((s) => s.agent.id === 'claude' && s.project);
  const leads = new Map();
  for (const s of claude.filter((x) => !x.jobId && x.kind === 'interactive').sort((a, b) => a.startedAt - b.startedAt)) {
    if (!leads.has(s.project)) leads.set(s.project, s.id);
  }
  for (const s of sessions) s.lead = (claude.includes(s) && s.jobId && leads.get(s.project)) || null;
}

module.exports = { projectOf, assignLeads };
