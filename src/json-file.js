'use strict';
// Careful edits of other programs' JSON settings: a file that does not parse is left alone, every change is
// preceded by a timestamped backup and written atomically (symlinks followed), indentation and line ends stay.
const fs = require('fs');
const path = require('path');

const BACKUP_KEEP = 10;
let counter = 0;
const isObj = (x) => !!x && typeof x === 'object' && !Array.isArray(x);

function writeAtomic(file, data) {
  let target = file, mode;
  try { target = fs.realpathSync(file); mode = fs.statSync(target).mode & 0o777; } catch { /* new file */ }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const tmp = path.join(path.dirname(target), `.${path.basename(target)}.${process.pid}.${Date.now()}.tmp`);
  try {
    fs.writeFileSync(tmp, data, mode ? { mode } : undefined);
    fs.renameSync(tmp, target);
  } catch (e) { try { fs.unlinkSync(tmp); } catch { /* gone */ } throw e; }
}

function backup(file) {
  let target;
  try { target = fs.realpathSync(file); } catch { return null; }
  const ts = new Date().toISOString().replace(/[:.]/g, '-') + '-' + (counter++);
  const dest = `${target}.bak-agent-monitor-${ts}`;
  fs.copyFileSync(target, dest);
  try {   // keep the newest few of our own backups
    const dir = path.dirname(target), base = path.basename(target) + '.bak-agent-monitor-';
    for (const f of fs.readdirSync(dir).filter((f) => f.startsWith(base)).sort().slice(0, -BACKUP_KEEP)) fs.unlinkSync(path.join(dir, f));
  } catch { /* best effort */ }
  return dest;
}

/** { data, text, exists } or { error }. A missing or empty file is an empty object. */
function readJson(file) {
  const name = path.basename(file);
  let text;
  try { text = fs.readFileSync(file, 'utf8'); }
  catch (e) { return e.code === 'ENOENT' ? { data: {}, text: null, exists: false } : { error: `Cannot read ${name}: ${e.message}` }; }
  const body = text.replace(/^\uFEFF/, '');
  if (!body.trim()) return { data: {}, text, exists: true };
  try {
    const data = JSON.parse(body);
    if (!isObj(data)) return { error: `${name} is not a JSON object` };
    return { data, text, exists: true };
  } catch (e) { return { error: `${name} is not valid JSON: ${e.message}` }; }
}

/** Writes `data` in the style of what `was` (from readJson) looked like. Returns the backup's path. */
function saveJson(file, was, data) {
  const indent = was.text ? (/^([ \t]+)"/m.exec(was.text)?.[1] ?? 2) : 2;
  let out = JSON.stringify(data, null, indent);
  if (!was.text || /\n$/.test(was.text)) out += '\n';
  if (was.text && /\r\n/.test(was.text)) out = out.replace(/\r?\n/g, '\r\n');
  const bom = was.text && was.text.charCodeAt(0) === 0xFEFF ? '\uFEFF' : '';
  const bak = was.exists ? backup(file) : null;
  writeAtomic(file, bom + out);
  return bak;
}

module.exports = { isObj, writeAtomic, readJson, saveJson };
