'use strict';

/**
 * lib/output.js: what the orkosi command prints.
 *
 *   stdout  the result: a table or a few lines for a person, or with --json the API's answer as it arrived
 *           ({ data } for one thing, { data, page } for a list) and nothing else
 *   stderr  everything that is not the result: prompts, notes, --debug lines and errors
 *
 * Colour (bold table headings) only when stdout is a terminal, NO_COLOR is unset and TERM is not "dumb". Text the
 * API sent is printed without control characters, so a product name or a log line cannot move the cursor or
 * recolour the terminal.
 */

const { redact } = require('./redact');

const ESC = String.fromCharCode(27);
const ANSI_SEQUENCE = new RegExp(`${ESC}\\[[0-9;?]*[ -/]*[@-~]`, 'g');
const MAX_COLUMNS = 8;
const MAX_DEPTH = 6;

/** @param {{ isTTY?: boolean }} stream @param {Record<string, string|undefined>} env */
const useColor = (stream, env) => Boolean(stream && stream.isTTY) && !env.NO_COLOR && env.TERM !== 'dumb';

/**
 * Text from the API as it is safe to print: no escape sequences, no control characters.
 * @param {unknown} value @param {boolean} [keepNewlines]
 */
function clean(value, keepNewlines = false) {
  const text = String(value ?? '').replace(ANSI_SEQUENCE, '');
  let out = '';
  for (const ch of text) {
    const code = ch.codePointAt(0);
    const isControl = code < 32 || (code >= 127 && code < 160);
    if (code === 10) out += keepNewlines ? '\n' : ' ';
    else if (code === 9) out += ' ';
    else if (!isControl) out += ch;
  }
  return out;
}

/** One table cell: one line, cut at `max` characters. @param {unknown} value @param {number} [max] */
function cell(value, max = 0) {
  if (value === null || value === undefined || value === '') return '-';
  const text = clean(typeof value === 'object' ? JSON.stringify(value) : value).trim() || '-';
  return max && text.length > max ? `${text.slice(0, max - 3)}...` : text;
}

/** "2026-11-18T01:42:10.000Z" as "2026-11-18 01:42" (UTC, as the API sent it). @param {unknown} value */
function shortDate(value) {
  if (!value) return '-';
  const m = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})/.exec(String(value));
  return m ? `${m[1]} ${m[2]}` : cell(value);
}

/**
 * A table: a heading row, then one line per row, columns padded to their widest cell.
 * @param {Array<{ title: string, key?: string, get?: (row: any) => unknown, max?: number }>} columns
 * @param {any[]} rows
 * @param {{ color?: boolean }} [opts]
 */
function table(columns, rows, { color = false } = {}) {
  const body = rows.map((row) => columns.map((c) => cell(c.get ? c.get(row) : row[c.key], c.max)));
  const widths = columns.map((c, i) => Math.max(c.title.length, ...body.map((cells) => cells[i].length)));
  const format = (cells) =>
    cells
      .map((text, i) => text.padEnd(widths[i]))
      .join('  ')
      .trimEnd();
  const head = format(columns.map((c) => c.title));
  return [color ? `${ESC}[1m${head}${ESC}[0m` : head, ...body.map(format)].join('\n');
}

/** Label and value lines with the values in one column. @param {Array<[string, unknown]>} pairs */
function keyValues(pairs) {
  const shown = pairs.filter(([, value]) => value !== undefined);
  const width = Math.max(0, ...shown.map(([label]) => label.length));
  return shown.map(([label, value]) => `${label.padEnd(width)}  ${cell(value)}`).join('\n');
}

const isScalar = (v) => v === null || ['string', 'number', 'boolean'].includes(typeof v);
const isRecord = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const isFlatRecord = (v) => isRecord(v) && Object.values(v).every(isScalar);

function scalarText(value) {
  if (value === null || value === undefined || value === '') return '-';
  return clean(value, true).trimEnd();
}

const indent = (text, pad) =>
  text
    .split('\n')
    .map((line) => (line ? `${pad}${line}` : line))
    .join('\n');

/**
 * Any answer of an action as text a person can read: a list of alike rows as a table, a record as "name: value"
 * lines, a long text (a log) as it is. The shape is the action's own, so nothing here knows a field name.
 * @param {unknown} value @param {{ color?: boolean }} [opts] @param {number} [depth]
 * @returns {string}
 */
function renderValue(value, opts = {}, depth = 0) {
  if (isScalar(value) || value === undefined) return scalarText(value);
  if (depth >= MAX_DEPTH) return clean(JSON.stringify(value));
  if (Array.isArray(value)) {
    if (!value.length) return '(none)';
    if (value.every(isScalar)) return value.map((v) => `- ${scalarText(v)}`).join('\n');
    if (value.every(isFlatRecord)) {
      const keys = [...new Set(value.flatMap((row) => Object.keys(row)))];
      if (keys.length && keys.length <= MAX_COLUMNS)
        return table(
          keys.map((key) => ({ key, title: clean(key).toUpperCase(), max: 80 })),
          value,
          opts,
        );
    }
    return value.map((v) => `-${indent(renderValue(v, opts, depth + 1), '  ').slice(1)}`).join('\n');
  }
  return Object.entries(value)
    .map(([key, v]) => {
      const label = clean(key);
      const text = renderValue(v, opts, depth + 1);
      const inline = (isScalar(v) || v === undefined) && !text.includes('\n');
      return inline ? `${label}: ${text}` : `${label}:\n${indent(text, '  ')}`;
    })
    .join('\n');
}

/**
 * The printer of one run.
 * @param {{ stdout: any, stderr: any, env: Record<string, string|undefined> }} io
 * @param {{ json?: boolean }} flags
 */
function createOutput(io, { json = false } = {}) {
  const color = !json && useColor(io.stdout, io.env);
  return {
    json,
    color,
    /** A line of the result. */
    line: (text = '') => io.stdout.write(`${text}\n`),
    /** Something a person should know that is not the result (never printed with --json). */
    note: (text) => {
      if (!json) io.stderr.write(`${text}\n`);
    },
    /** The result: the API's answer with --json, else what `human` prints. */
    emit(body, human) {
      if (json) io.stdout.write(`${JSON.stringify(body ?? null, null, 2)}\n`);
      else human();
    },
    table: (columns, rows) => table(columns, rows, { color }),
    render: (value) => renderValue(value, { color }),
  };
}

/**
 * An error on stderr: the API's code, message and request id for a person, or one JSON line with --json.
 * @param {{ stderr: any }} io
 * @param {any} err
 * @param {{ json?: boolean, secrets?: Array<string|null|undefined> }} [opts]
 */
function printError(io, err, { json = false, secrets = [] } = {}) {
  const safe = (text) => redact(clean(text, true), secrets);
  const code = String((err && err.code) || 'UNEXPECTED');
  const message = safe((err && err.message) || 'Something went wrong.');
  const status = (err && err.status) || null;
  const requestId = (err && err.requestId) || null;
  const hint = err && err.hint ? safe(err.hint) : null;
  if (json) {
    const details = err && Array.isArray(err.details) ? JSON.parse(redact(JSON.stringify(err.details), secrets)) : [];
    io.stderr.write(`${JSON.stringify({ error: { code, message, status, requestId, details, hint } })}\n`);
    return;
  }
  const lines = [`error: ${message}`, `  code: ${code}`];
  if (status) lines.push(`  status: ${status}`);
  if (requestId) lines.push(`  request id: ${safe(requestId)}`);
  if (hint) lines.push(`  hint: ${hint}`);
  io.stderr.write(`${lines.join('\n')}\n`);
}

module.exports = { useColor, clean, cell, shortDate, table, keyValues, renderValue, createOutput, printError };
