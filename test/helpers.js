'use strict';

/**
 * test/helpers.js: what every suite of the orkosi command line shares. A fake of the public API on
 * 127.0.0.1 (node:http, it records every request it gets), a temporary HOME, and cli(): the real run() of
 * ../lib/main.js with captured streams. Nothing here reaches a network beyond this computer, and no key is real.
 */

const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { PassThrough } = require('node:stream');
const { run } = require('../lib/main');

/** The length and the prefix of a real key; never a real one. */
const KEY = `ak_${'t'.repeat(48)}`;
const PREFIX = '/api/v1/public';
/** A route that never answers (for the deadline) and one that drops the connection (for the retry). */
const HANG = Symbol('hang');
const DROP = Symbol('drop');

const ok = (body, status = 200, headers = {}) => ({ status, body, headers });
const refusal = (status, code, message, requestId = 'req-test-1') => ({
  status,
  body: { error: { code, message, details: [], requestId } },
});

/**
 * A fake of the public API. `routes` maps "METHOD /path" (the path after /api/v1/public) to an answer
 * { status, body, headers } or to a function of the recorded call that returns one; anything else answers the 404
 * envelope. `seen` is every request in order: { method, path, query, headers, body }.
 * @param {import('node:test').TestContext} t
 * @param {Record<string, any>} [routes]
 */
async function fakeApi(t, routes = {}) {
  const seen = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
    });
    req.on('end', async () => {
      const url = new URL(req.url, 'http://127.0.0.1');
      const call = {
        method: req.method,
        path: url.pathname.startsWith(PREFIX) ? url.pathname.slice(PREFIX.length) : `(outside the API) ${url.pathname}`,
        query: Object.fromEntries(url.searchParams),
        headers: req.headers,
        body: raw ? JSON.parse(raw) : null,
      };
      seen.push(call);
      const route = routes[`${call.method} ${call.path}`];
      const answer = typeof route === 'function' ? await route(call, seen) : route;
      if (answer === HANG) return;
      if (answer === DROP) {
        req.socket.destroy();
        return;
      }
      const { status, body, headers = {}, text } = answer || refusal(404, 'NOT_FOUND', 'Route not found', 'req-404');
      res.writeHead(status, { 'content-type': text === undefined ? 'application/json' : 'text/html', ...headers });
      res.end(text === undefined ? JSON.stringify(body) : text);
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(
    () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(resolve);
      }),
  );
  const made = (method, route) => seen.filter((c) => c.method === method && c.path === route);
  return { url: `http://127.0.0.1:${server.address().port}`, seen, routes, made };
}

/** A HOME that exists for one test. @param {import('node:test').TestContext} t */
function tempHome(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orkosi-cli-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** stdout or stderr of a run, kept as text. @param {boolean} [isTTY] */
function capture(isTTY = false) {
  const stream = {
    isTTY,
    text: '',
    write(chunk) {
      stream.text += String(chunk);
      return true;
    },
  };
  return stream;
}

/** stdin that is not a terminal: `text` piped in, then the end. @param {string} [text] */
function piped(text = '') {
  const stdin = new PassThrough();
  stdin.end(text);
  return stdin;
}

/**
 * stdin that is a terminal. What the person types is written with keys(); raw mode switches are recorded.
 * @param {string} [typed] typed ahead, as if the person answered at once
 */
function terminal(typed = '') {
  const stdin = new PassThrough();
  stdin.isTTY = true;
  stdin.rawModes = [];
  stdin.setRawMode = (on) => {
    stdin.rawModes.push(on);
    return stdin;
  };
  if (typed) stdin.write(typed);
  return stdin;
}

/**
 * Run the command line as a terminal would, against the fake API.
 * @param {import('node:test').TestContext} t
 * @param {string[]} argv
 * @param {{ api?: { url: string }|null, env?: Record<string, string>, home?: string, stdin?: any, stdoutTTY?: boolean,
 *   signedIn?: boolean }} [o] signedIn: ORKOSI_API_KEY carries KEY (the default); false leaves the run without a key
 */
async function cli(
  t,
  argv,
  { api = null, env = {}, home = null, stdin = null, stdoutTTY = false, signedIn = true } = {},
) {
  const stdout = capture(stdoutTTY);
  const stderr = capture(false);
  const fullEnv = {
    HOME: home || tempHome(t),
    ...(api ? { ORKOSI_API_URL: api.url } : {}),
    ...(signedIn ? { ORKOSI_API_KEY: KEY } : {}),
    ...env,
  };
  const code = await run(argv, { env: fullEnv, stdin: stdin || piped(), stdout, stderr, retryDelayMs: 1 });
  return { code, stdout: stdout.text, stderr: stderr.text, env: fullEnv };
}

/** One row of GET /actions, as services/messaging/assistant-bridge.js describe() answers it. */
function actionRow(name, access, properties = {}, required = [], extra = {}) {
  return {
    name,
    tool: `orkosi_${name}`,
    title: `Title of ${name}`,
    access,
    scope: access === 'read' ? 'workspace:read' : 'workspace:write',
    description: `What ${name} does.`,
    input_schema: { type: 'object', properties, required, additionalProperties: false },
    allowed: true,
    ...extra,
  };
}

const text = { type: 'string' };

const whole = { type: 'integer' };
const environment = { type: 'string', enum: ['dev', 'production'] };

/**
 * The actions the fake server offers, with the input schemas the real server declares on GET /actions:
 * product_slug everywhere but list_env_vars, a variable is a `key`, the six hosting changes are confirmations and
 * all but add_domain require the environment.
 */
const ACTIONS = [
  actionRow(
    'deploy_product',
    'confirm',
    { product_slug: text, environment: { type: 'string', enum: ['dev', 'production'] } },
    ['environment'],
  ),
  actionRow('promote_to_production', 'confirm', { product_slug: text }),
  actionRow('get_build_log', 'read', { product_slug: text, environment: text }),
  actionRow('list_env_vars', 'read', { product: text }, ['product']),
  actionRow('get_launch_checklist', 'read', { product_slug: text }),
  actionRow('list_deployments', 'read', { product_slug: text, environment, limit: whole }),
  actionRow('get_runtime_logs', 'read', {
    product_slug: text,
    environment,
    lines: whole,
    minutes: whole,
    filter: text,
    errors_only: { type: 'boolean' },
  }),
  actionRow('get_hosting_metrics', 'read', {
    product_slug: text,
    environment,
    range: { type: 'string', enum: ['1h', '24h', '7d'] },
  }),
  actionRow('list_domains', 'read', { product_slug: text }),
  actionRow('rollback_deployment', 'confirm', { product_slug: text, environment, deployment_id: whole }, [
    'environment',
  ]),
  actionRow('set_env_var', 'confirm', { product_slug: text, environment, key: text, value: text }, [
    'environment',
    'key',
    'value',
  ]),
  actionRow('delete_env_var', 'confirm', { product_slug: text, environment, key: text }, ['environment', 'key']),
  actionRow('add_domain', 'confirm', { product_slug: text, domain: text, environment }, ['domain']),
  actionRow('pause_hosting', 'confirm', { product_slug: text, environment }, ['environment']),
  actionRow('resume_hosting', 'confirm', { product_slug: text, environment }, ['environment']),
];

const actionsBody = (rows = ACTIONS) => ({ data: { actions: rows, summary: { bridged: rows.length } } });

/** What POST /actions/<name> answers for a read or a write. */
const actionAnswer = (name, result, summary = null) => ok({ data: { action: name, result, summary } });

/** What POST /actions/<name> answers for a change: 202, nothing has happened yet. */
const proposal = (name, id, card = {}) =>
  ok(
    {
      data: {
        action: name,
        result: {
          needs_confirmation: true,
          confirmation_id: id,
          confirmation: {
            id,
            tool: name,
            title: card.title || 'Deploy My App to dev',
            summary: card.summary || 'The latest code goes to the test copy.',
            facts: card.facts || [
              { label: 'Product', value: 'My App (my-app)' },
              { label: 'Environment', value: 'dev' },
            ],
            status: 'pending',
            expires_at: '2026-11-18T02:00:00.000Z',
          },
          next: 'Nothing has changed yet.',
        },
        summary: null,
      },
    },
    202,
  );

module.exports = {
  KEY,
  HANG,
  DROP,
  ACTIONS,
  ok,
  refusal,
  fakeApi,
  tempHome,
  capture,
  piped,
  terminal,
  cli,
  actionRow,
  actionsBody,
  actionAnswer,
  proposal,
};
