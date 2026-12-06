'use strict';

/**
 * lib/http.js: how the orkosi command reaches the public API (/api/v1/public/*) with the caller's key.
 *
 * Safe by default:
 *   - every request has a deadline (60 s unless --timeout says otherwise);
 *   - a GET that never got an answer (connection refused or reset, no answer in time) is sent once more; anything
 *     that changes something is sent exactly once;
 *   - a redirect is never followed: the key goes to the server the person named and nowhere else;
 *   - --debug prints the method, the path, the status and the request id of each request, never a header, a query
 *     value or a body, and every line passes through the redaction of ./redact.js.
 *
 * An answer outside 2xx becomes a CliError carrying the API's own code, message and requestId (the envelope
 * { error: { code, message, details, requestId } }; the older { error: "words", code } is read too).
 */

const { CliError, EXIT } = require('./errors');
const { API_PREFIX } = require('./config');
const { redact } = require('./redact');

const DEFAULT_TIMEOUT_MS = 60_000;
const RETRY_DELAY_MS = 250;

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Why a request never got an answer, in words. @param {any} err @param {number} timeoutMs */
function reasonOf(err, timeoutMs) {
  if (err && (err.name === 'TimeoutError' || err.name === 'AbortError'))
    return { code: 'TIMEOUT', text: `no answer within ${timeoutMs / 1000} s` };
  const cause = err && err.cause;
  const detail = (cause && (cause.code || cause.message)) || (err && err.message) || 'network error';
  return { code: 'NETWORK_ERROR', text: String(detail) };
}

/**
 * The API's refusal as a CliError.
 * @param {number} status @param {any} body @param {string|null} headerRequestId @param {string|null} retryAfter
 */
function apiError(status, body, headerRequestId, retryAfter) {
  const raw = body && body.error;
  const envelope = raw && typeof raw === 'object' ? raw : null;
  const code = String((envelope && envelope.code) || (body && body.code) || `HTTP_${status}`);
  const message = String(
    (envelope && envelope.message) ||
      (typeof raw === 'string' && raw) ||
      (body && typeof body.message === 'string' && body.message) ||
      `The server answered ${status}.`,
  );
  let hint = null;
  if (status === 401) hint = 'Run "orkosi login" with a valid key, or check ORKOSI_API_KEY.';
  else if (status === 429) {
    const seconds = retryAfter || (body && body.retryAfter);
    hint = seconds ? `Try again in ${seconds} s.` : 'Try again in a moment.';
  }
  return new CliError(message, {
    code,
    status,
    exitCode: status === 401 ? EXIT.NOT_SIGNED_IN : EXIT.ERROR,
    requestId: (envelope && envelope.requestId) || headerRequestId || null,
    details: envelope && Array.isArray(envelope.details) ? envelope.details : [],
    hint,
  });
}

/**
 * @param {{ apiKey: string, apiUrl: string, version: string, fetchImpl?: typeof fetch, timeoutMs?: number,
 *   retryDelayMs?: number, debug?: ((line: string) => void)|null }} o
 */
function createClient({
  apiKey,
  apiUrl,
  version,
  fetchImpl = fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  retryDelayMs = RETRY_DELAY_MS,
  debug = null,
}) {
  const say = (line) => {
    if (debug) debug(redact(line, [apiKey]));
  };

  /**
   * One call to the public API.
   * @param {{ method?: string, path: string, query?: Record<string, any>|null, body?: Record<string, any>|null }} call
   * @returns {Promise<{ status: number, body: any, requestId: string|null }>}
   */
  async function request({ method = 'GET', path, query = null, body = null }) {
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(query || {})) {
      if (v !== undefined && v !== null && v !== '') params.set(k, String(v));
    }
    const qs = params.toString();
    const url = `${apiUrl}${API_PREFIX}${path}${qs ? `?${qs}` : ''}`;
    const headers = {
      authorization: `Bearer ${apiKey}`,
      accept: 'application/json',
      'user-agent': `orkosi-cli/${version}`,
      ...(body ? { 'content-type': 'application/json' } : {}),
    };
    const attempts = method === 'GET' ? 2 : 1;

    for (let attempt = 1; ; attempt += 1) {
      const started = Date.now();
      let res;
      let text;
      try {
        res = await fetchImpl(url, {
          method,
          headers,
          body: body ? JSON.stringify(body) : undefined,
          redirect: 'manual',
          signal: AbortSignal.timeout(timeoutMs),
        });
        text = await res.text();
      } catch (err) {
        const reason = reasonOf(err, timeoutMs);
        say(`[debug] ${method} ${path} -> ${reason.code} (${Date.now() - started} ms, attempt ${attempt})`);
        if (attempt < attempts) {
          await wait(retryDelayMs);
          continue;
        }
        throw new CliError(redact(`Could not reach ${apiUrl}: ${reason.text}.`, [apiKey]), {
          code: reason.code,
          hint: 'Check the connection and ORKOSI_API_URL.',
        });
      }

      const requestId = res.headers.get('x-request-id');
      let parsed = null;
      let isJson = true;
      try {
        parsed = text ? JSON.parse(text) : null;
      } catch {
        isJson = false;
      }
      const shownId = (parsed && parsed.error && parsed.error.requestId) || requestId || '-';
      say(`[debug] ${method} ${path} -> ${res.status} (${Date.now() - started} ms) request-id=${shownId}`);

      if (res.status >= 300 && res.status < 400)
        throw new CliError(`${apiUrl} answered with a redirect (${res.status}); the key was not sent on.`, {
          code: 'REDIRECTED',
          status: res.status,
          hint: 'Set ORKOSI_API_URL to the address the server really answers at.',
        });
      if (!res.ok) throw apiError(res.status, isJson ? parsed : null, requestId, res.headers.get('retry-after'));
      if (!isJson)
        throw new CliError(`${apiUrl} answered ${res.status} with something that is not JSON.`, {
          code: 'NOT_JSON',
          status: res.status,
          requestId,
          hint: 'Check that ORKOSI_API_URL is the address of an Orkosi server.',
        });
      return { status: res.status, body: parsed, requestId };
    }
  }

  return { request, apiUrl };
}

module.exports = { createClient, apiError, DEFAULT_TIMEOUT_MS };
