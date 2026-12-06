'use strict';

/**
 * lib/redact.js: every line the orkosi command writes about a request or an error passes through here, so an
 * API key never reaches a terminal, a CI log or a bug report. Two nets: the exact key this run holds, and anything
 * shaped like an Orkosi key or a Bearer header (a key pasted into a URL, a message a proxy echoed back).
 */

const MASK = '[redacted]';
const KEY_SHAPED = /\bak_[A-Za-z0-9_-]{6,}/g;
const BEARER = /\bBearer\s+[^\s"',;]+/gi;

/**
 * @param {unknown} text
 * @param {Array<string|null|undefined>} [secrets] the exact values this run must never print
 * @returns {string}
 */
function redact(text, secrets = []) {
  let out = String(text ?? '');
  for (const secret of secrets) {
    if (typeof secret === 'string' && secret.length >= 4) out = out.split(secret).join(MASK);
  }
  return out.replace(BEARER, `Bearer ${MASK}`).replace(KEY_SHAPED, `ak_${MASK}`);
}

module.exports = { redact, MASK };
