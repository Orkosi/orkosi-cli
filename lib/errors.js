'use strict';

/**
 * lib/errors.js: the one error type of the orkosi command and its exit codes.
 *
 *   0    the command did what was asked
 *   1    the API refused it, or the command line was wrong
 *   2    not signed in (no key, or the server answered 401 to the key)
 *   130  cancelled at a prompt (a "no" to a confirmation, Ctrl-C)
 */

const EXIT = Object.freeze({ OK: 0, ERROR: 1, NOT_SIGNED_IN: 2, CANCELLED: 130 });

class CliError extends Error {
  /**
   * @param {string} message what a person reads
   * @param {{ code?: string, exitCode?: number, status?: number|null, requestId?: string|null, details?: any[], hint?: string|null }} [info]
   */
  constructor(
    message,
    { code = 'CLI_ERROR', exitCode = EXIT.ERROR, status = null, requestId = null, details = [], hint = null } = {},
  ) {
    super(message);
    this.name = 'CliError';
    this.code = code;
    this.exitCode = exitCode;
    this.status = status;
    this.requestId = requestId;
    this.details = details;
    this.hint = hint;
  }
}

/** A wrong command line: exit 1, with the words that say how to write it. */
const usage = (message, hint = null) => new CliError(message, { code: 'USAGE', hint });

/** A "no" or Ctrl-C at a prompt: exit 130. */
const cancelled = (message = 'Cancelled. Nothing changed.') =>
  new CliError(message, { code: 'CANCELLED', exitCode: EXIT.CANCELLED });

/** No key in the environment or in the config file: exit 2. */
const notSignedIn = () =>
  new CliError('Not signed in.', {
    code: 'NOT_SIGNED_IN',
    exitCode: EXIT.NOT_SIGNED_IN,
    hint: 'Run "orkosi login", or set ORKOSI_API_KEY (for CI).',
  });

module.exports = { EXIT, CliError, usage, cancelled, notSignedIn };
