'use strict';
/** The last paragraph of an agent's final message, when it asks something. */
function closingQuestion(text) {
  const last = String(text).split(/\n\s*\n/).filter((p) => p.trim()).pop() || '';
  return /\?(?=[\s"')\]*_]|$)/.test(last) ? last.trim() : '';
}
module.exports = { closingQuestion };
