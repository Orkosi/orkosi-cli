'use strict';

/**
 * lib/prompt.js: the two questions the orkosi command ever asks a person, both on stderr so stdout stays the
 * result.
 *
 *   readSecret  a value that must not appear on screen (the API key at login, the value of an environment
 *               variable): the terminal is put in raw mode and nothing typed is echoed. When stdin is not a
 *               terminal the first line of it is the value (printf '%s' "$KEY" | orkosi login).
 *   askYesNo    "y" or "yes" is a yes, anything else is a no. Ctrl-C, or stdin closing before an answer, cancels.
 */

const readline = require('node:readline');
const { cancelled } = require('./errors');

const CTRL_C = '\u0003';
const CTRL_D = '\u0004';
const ESCAPE = '\u001b';
const BACKSPACE = new Set(['\u007f', '\b']);

/** The first line of a stream that is not a terminal. @param {any} stdin @returns {Promise<string>} */
function firstLine(stdin) {
  return new Promise((resolve, reject) => {
    let buffer = '';
    const done = (value) => {
      stdin.removeListener('data', onData);
      stdin.removeListener('end', onEnd);
      stdin.removeListener('error', onError);
      stdin.pause();
      resolve(value);
    };
    const onData = (chunk) => {
      buffer += chunk.toString('utf8');
      const at = buffer.indexOf('\n');
      if (at >= 0) done(buffer.slice(0, at).replace(/\r$/, ''));
    };
    const onEnd = () => done(buffer.replace(/\r$/, ''));
    const onError = (err) => reject(err);
    stdin.on('data', onData);
    stdin.on('end', onEnd);
    stdin.on('error', onError);
    stdin.resume();
  });
}

/**
 * Ask for a secret without showing it.
 * @param {{ stdin: any, stderr: any }} io
 * @param {string} label
 * @returns {Promise<string>}
 */
function readSecret(io, label) {
  const { stdin, stderr } = io;
  if (!stdin.isTTY || typeof stdin.setRawMode !== 'function') return firstLine(stdin);
  stderr.write(label);
  return new Promise((resolve, reject) => {
    let value = '';
    const finish = (settle, arg) => {
      stdin.removeListener('data', onData);
      stdin.setRawMode(false);
      stdin.pause();
      stderr.write('\n');
      settle(arg);
    };
    const onData = (chunk) => {
      const text = chunk.toString('utf8');
      if (text.startsWith(ESCAPE)) return; // an arrow or a function key: not part of a secret
      for (const ch of text) {
        if (ch === '\r' || ch === '\n') return finish(resolve, value);
        if (ch === CTRL_C) return finish(reject, cancelled());
        if (ch === CTRL_D) return value ? finish(resolve, value) : finish(reject, cancelled());
        if (BACKSPACE.has(ch)) value = value.slice(0, -1);
        else if (ch >= ' ') value += ch;
      }
    };
    stdin.setRawMode(true);
    stdin.resume();
    stdin.on('data', onData);
  });
}

/**
 * Ask a yes/no question; the default is no.
 * @param {{ stdin: any, stderr: any }} io
 * @param {string} question
 * @returns {Promise<boolean>}
 */
function askYesNo(io, question) {
  return new Promise((resolve, reject) => {
    const rl = readline.createInterface({ input: io.stdin, output: io.stderr });
    let answered = false;
    rl.on('SIGINT', () => {
      io.stderr.write('\n');
      rl.close();
    });
    rl.on('close', () => {
      if (!answered) reject(cancelled());
    });
    rl.question(`${question} [y/N] `, (answer) => {
      answered = true;
      rl.close();
      resolve(/^y(es)?$/i.test(String(answer).trim()));
    });
  });
}

module.exports = { readSecret, askYesNo };
