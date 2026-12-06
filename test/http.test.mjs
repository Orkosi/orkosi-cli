/**
 * How a request leaves and what happens when no answer comes: the headers every request carries, the deadline, one
 * more try for a GET that never got an answer and none for anything that changes something, a redirect that is
 * never followed, and --debug lines that name the method, the path, the status and the request id and nothing else.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createRequire } from 'node:module';

// The command line is CommonJS (it must start on a bare Node.js without a build); the suites are node:test modules.
const require = createRequire(import.meta.url);
const { run, VERSION } = require('../lib/main');
const { createClient } = require('../lib/http');
const { CliError } = require('../lib/errors');
const {
  cli,
  fakeApi,
  capture,
  piped,
  tempHome,
  ok,
  refusal,
  actionsBody,
  actionAnswer,
  KEY,
  HANG,
  DROP,
} = require('./helpers');

const CREDITS = { data: { balance: 5, reserved: 0, available: 5 } };

/** What fetch resolves to, as far as the client reads it: a 200 with this text. @param {string} text */
const answerOf = (text) => ({ status: 200, ok: true, headers: { get: () => null }, text: async () => text });

/** An address on this computer where nothing listens. */
async function closedPort() {
  const server = http.createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return `http://127.0.0.1:${port}`;
}

test('every request: the key as a Bearer header, JSON asked for, the tool named, under /api/v1/public', async (t) => {
  const api = await fakeApi(t, {
    'GET /credits': ok(CREDITS),
    'GET /actions': ok(actionsBody()),
    'POST /actions/resume_hosting': actionAnswer('resume_hosting', { resumed: true }),
  });
  assert.equal((await cli(t, ['credits'], { api })).code, 0);
  assert.equal((await cli(t, ['resume', 'my-app', '--env', 'dev'], { api })).code, 0);
  assert.equal(api.seen.length, 3);
  for (const call of api.seen) {
    assert.equal(call.headers.authorization, `Bearer ${KEY}`);
    assert.equal(call.headers.accept, 'application/json');
    assert.equal(call.headers['user-agent'], `orkosi-cli/${VERSION}`);
    assert.ok(!call.path.startsWith('(outside the API)'), call.path);
  }
  const [get, , post] = api.seen;
  assert.equal(get.headers['content-type'], undefined, 'a GET has no body and says so');
  assert.equal(get.body, null);
  assert.equal(post.headers['content-type'], 'application/json');
  assert.deepEqual(post.body, { input: { product_slug: 'my-app', environment: 'dev' } });
});

test('a GET that never got an answer is sent once more, and the second answer is used', async (t) => {
  const api = await fakeApi(t, { 'GET /credits': (call, seen) => (seen.length === 1 ? DROP : ok(CREDITS)) });
  const out = await cli(t, ['credits', '--json'], { api });
  assert.equal(out.code, 0);
  assert.deepEqual(JSON.parse(out.stdout), CREDITS);
  assert.equal(out.stderr, '', 'a retry that worked is not worth a line');
  assert.equal(api.made('GET', '/credits').length, 2);
});

test('a GET that fails twice: exit 1 with NETWORK_ERROR after exactly two tries', async (t) => {
  const api = await fakeApi(t, { 'GET /credits': DROP });
  const out = await cli(t, ['credits'], { api });
  assert.equal(out.code, 1);
  assert.equal(out.stdout, '');
  assert.match(
    out.stderr,
    /^error: Could not reach http:\/\/127\.0\.0\.1:\d+: .+\.\n {2}code: NETWORK_ERROR\n {2}hint: Check the connection and ORKOSI_API_URL\.\n$/,
  );
  assert.equal(api.seen.length, 2);
});

test('a request that changes something is sent exactly once, whatever happens to it', async (t) => {
  const api = await fakeApi(t, {
    'GET /actions': ok(actionsBody()),
    'POST /actions/resume_hosting': DROP,
    'POST /actions/add_domain': HANG,
  });
  const dropped = await cli(t, ['resume', 'my-app', '--env', 'dev'], { api });
  assert.equal(dropped.code, 1);
  assert.match(dropped.stderr, /code: NETWORK_ERROR/);
  assert.equal(api.made('POST', '/actions/resume_hosting').length, 1);

  const late = await cli(t, ['domains', 'add', 'my-app', 'example.com', '--timeout', '0.2'], { api });
  assert.equal(late.code, 1);
  assert.match(late.stderr, /no answer within 0\.2 s\.\n {2}code: TIMEOUT/);
  assert.equal(api.made('POST', '/actions/add_domain').length, 1);
});

test('the deadline: a server that never answers ends the run with TIMEOUT instead of hanging', async (t) => {
  const api = await fakeApi(t, { 'GET /credits': HANG });
  const started = Date.now();
  const out = await cli(t, ['credits', '--timeout', '0.15', '--debug'], { api });
  assert.equal(out.code, 1);
  assert.ok(Date.now() - started < 5000);
  assert.equal(api.seen.length, 2, 'it is a GET: one more try');
  const lines = out.stderr.split('\n');
  assert.match(lines[0], /^\[debug\] GET \/credits -> TIMEOUT \(\d+ ms, attempt 1\)$/);
  assert.match(lines[1], /^\[debug\] GET \/credits -> TIMEOUT \(\d+ ms, attempt 2\)$/);
  assert.match(lines[2], /^error: Could not reach http:\/\/127\.0\.0\.1:\d+: no answer within 0\.15 s\.$/);
  assert.equal(lines[3], '  code: TIMEOUT');
});

test('nothing listens at the address: NETWORK_ERROR with the reason, as JSON too', async (t) => {
  const url = await closedPort();
  const out = await cli(t, ['credits', '--json'], { api: { url } });
  assert.equal(out.code, 1);
  assert.equal(out.stdout, '');
  const { error } = JSON.parse(out.stderr);
  assert.equal(error.code, 'NETWORK_ERROR');
  assert.equal(error.message, `Could not reach ${url}: ECONNREFUSED.`);
  assert.equal(error.requestId, null);
});

test('a redirect is never followed: the key does not travel to another server', async (t) => {
  const elsewhere = await fakeApi(t, { 'GET /credits': ok(CREDITS) });
  const api = await fakeApi(t, {
    'GET /credits': { status: 302, body: {}, headers: { location: `${elsewhere.url}/api/v1/public/credits` } },
  });
  const out = await cli(t, ['credits'], { api });
  assert.equal(out.code, 1);
  assert.match(
    out.stderr,
    /answered with a redirect \(302\); the key was not sent on\.\n {2}code: REDIRECTED\n {2}status: 302/,
  );
  assert.equal(api.seen.length, 1, 'an answer, even a redirect, is not retried');
  assert.equal(elsewhere.seen.length, 0);
});

test('a 200 that is not JSON (some other web server): NOT_JSON, never a crash', async (t) => {
  const api = await fakeApi(t, { 'GET /credits': { status: 200, text: '<html>Welcome</html>' } });
  const out = await cli(t, ['credits'], { api });
  assert.equal(out.code, 1);
  assert.match(out.stderr, /with something that is not JSON\.\n {2}code: NOT_JSON\n {2}status: 200/);
});

test('plain http to another computer is refused before any request; https and localhost are accepted', async (t) => {
  const calls = [];
  const fetchSpy = async (url, init) => {
    calls.push({ url: String(url), init });
    return answerOf(JSON.stringify(CREDITS));
  };
  const go = async (argv, env = {}) => {
    const io = {
      env: { HOME: tempHome(t), ORKOSI_API_KEY: KEY, ...env },
      stdin: piped(),
      stdout: capture(),
      stderr: capture(),
      fetch: fetchSpy,
    };
    return { code: await run(argv, io), stdout: io.stdout.text, stderr: io.stderr.text };
  };

  for (const bad of [
    'http://orkosi.example',
    'http://10.0.0.5:5000',
    'ftp://orkosi.com',
    'orkosi.com',
    'https://user:pw@orkosi.com',
  ]) {
    const out = await go(['credits'], { ORKOSI_API_URL: bad });
    assert.equal(out.code, 1, bad);
    assert.match(out.stderr, /^error: ORKOSI_API_URL (must|is not)/, bad);
    assert.match(out.stderr, /code: USAGE/);
  }
  assert.equal(calls.length, 0, 'no request left for an address that was refused');

  assert.equal((await go(['credits'])).code, 0);
  assert.equal(calls[0].url, 'https://orkosi.com/api/v1/public/credits', 'the default server');
  assert.equal((await go(['credits'], { ORKOSI_API_URL: 'https://dev.orkosi.com/' })).code, 0);
  assert.equal(calls[1].url, 'https://dev.orkosi.com/api/v1/public/credits');
  assert.equal(
    (await go(['credits', '--api-url', 'http://localhost:5000'], { ORKOSI_API_URL: 'https://dev.orkosi.com' })).code,
    0,
  );
  assert.equal(calls[2].url, 'http://localhost:5000/api/v1/public/credits', '--api-url wins over the environment');
  for (const call of calls) {
    assert.equal(call.init.redirect, 'manual');
    assert.ok(call.init.signal instanceof AbortSignal, 'every request has a deadline');
    assert.equal(call.init.headers.authorization, `Bearer ${KEY}`);
  }
});

test('--debug: method, path, status, time and request id on stderr; no key, no header, no query, no body', async (t) => {
  const api = await fakeApi(t, {
    'GET /products': ok({ data: [], page: { total: 0 } }, 200, { 'x-request-id': 'req-list' }),
    'GET /actions': ok(actionsBody(), 200, { 'x-request-id': 'req-actions' }),
    'POST /actions/set_env_var': {
      ...actionAnswer('set_env_var', { saved: true }),
      headers: { 'x-request-id': 'req-set' },
    },
    'GET /credits': refusal(403, 'INSUFFICIENT_SCOPE', 'Needs billing:read', 'req-envelope'),
  });
  const list = await cli(t, ['products', 'list', '--status', 'active', '--limit', '7', '--debug'], { api });
  assert.equal(list.code, 0);
  assert.deepEqual(api.seen[0].query, { status: 'active', limit: '7' }, 'the query did leave');
  assert.match(list.stderr, /^\[debug\] GET \/products -> 200 \(\d+ ms\) request-id=req-list\n$/);

  const secret = 'value-typed-do-not-print-me';
  const set = await cli(t, ['env', 'set', 'my-app', 'PARTNER_TOKEN', '--env', 'dev', '--debug'], {
    api,
    stdin: piped(`${secret}\n`),
  });
  assert.equal(set.code, 0);
  assert.equal(api.made('POST', '/actions/set_env_var')[0].body.input.value, secret, 'the value did leave');
  const debugLines = set.stderr.split('\n').filter((line) => line.startsWith('[debug]'));
  assert.equal(debugLines.length, 2);
  assert.match(debugLines[0], /^\[debug\] GET \/actions -> 200 \(\d+ ms\) request-id=req-actions$/);
  assert.match(debugLines[1], /^\[debug\] POST \/actions\/set_env_var -> 200 \(\d+ ms\) request-id=req-set$/);

  const refused = await cli(t, ['credits', '--debug'], { api });
  assert.match(refused.stderr, /^\[debug\] GET \/credits -> 403 \(\d+ ms\) request-id=req-envelope\n/);

  for (const out of [list, set, refused]) {
    for (const forbidden of [KEY, 'Bearer', 'authorization', secret, 'status=active', 'PARTNER_TOKEN']) {
      assert.ok(!out.stderr.includes(forbidden) && !out.stdout.includes(forbidden), forbidden);
    }
  }
});

test('createClient: empty query values are left out, and a debug line is redacted before it is handed over', async () => {
  const urls = [];
  const lines = [];
  const client = createClient({
    apiKey: KEY,
    apiUrl: 'https://orkosi.com',
    version: '9.9.9',
    debug: (line) => lines.push(line),
    fetchImpl: async (url) => {
      urls.push(String(url));
      return answerOf('{"data":[]}');
    },
  });
  const answer = await client.request({
    path: '/tasks',
    query: { status: 'todo', product_id: null, limit: undefined, q: '', offset: 0 },
  });
  assert.deepEqual(answer, { status: 200, body: { data: [] }, requestId: null });
  assert.equal(urls[0], 'https://orkosi.com/api/v1/public/tasks?status=todo&offset=0');
  await client.request({ path: `/products/${KEY}` });
  assert.equal(lines.length, 2);
  assert.match(lines[1], /^\[debug\] GET \/products\/\[redacted\] -> 200/);
});

test('createClient: a failure of fetch that names the key does not put it in the error', async () => {
  let tries = 0;
  const client = createClient({
    apiKey: KEY,
    apiUrl: 'https://orkosi.com',
    version: '9.9.9',
    retryDelayMs: 1,
    fetchImpl: async () => {
      tries += 1;
      throw new TypeError(`fetch failed for Bearer ${KEY}`);
    },
  });
  await assert.rejects(
    () => client.request({ path: '/me' }),
    (err) => {
      assert.ok(err instanceof CliError);
      assert.equal(err.code, 'NETWORK_ERROR');
      assert.ok(!err.message.includes(KEY));
      assert.match(err.message, /\[redacted\]/);
      return true;
    },
  );
  assert.equal(tries, 2);
  tries = 0;
  await assert.rejects(() => client.request({ method: 'POST', path: '/tasks', body: { title: 'x' } }), {
    code: 'NETWORK_ERROR',
  });
  assert.equal(tries, 1, 'a POST is never sent twice');
});
