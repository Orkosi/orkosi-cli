/**
 * What is printed and where. --json: stdout is the API's answer and nothing else, stderr stays empty. Colour only
 * on a terminal without NO_COLOR. Errors on stderr with the API's code, message and request id, and the exit code
 * that goes with each (1 the API refused or the command line was wrong, 2 not signed in).
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

// The command line is CommonJS (it must start on a bare Node.js without a build); the suites are node:test modules.
const require = createRequire(import.meta.url);
const { clean, cell, shortDate, table, keyValues, renderValue, useColor } = require('../lib/output');
const { cli, fakeApi, ok, refusal, actionsBody, actionAnswer, KEY } = require('./helpers');

const ID = '8036a080-05d7-49f4-b932-4a25779d355b';
const PRODUCT = { id: ID, slug: 'my-app', name: 'My App', status: 'active', lifecycle: 'live', url: null };
const ESC = String.fromCharCode(27);

/** One answer per read command, and the words that ask for it. */
const READS = [
  [
    ['whoami'],
    'GET /me',
    { data: { key: { id: 'k', name: 'ci', scopes: [] }, tenant: null, credits: null, products: 0 } },
  ],
  [
    ['products', 'list'],
    'GET /products',
    { data: [PRODUCT], page: { limit: 50, offset: 0, total: 1 }, meta: { total: 1 } },
  ],
  [['products', 'get', ID], `GET /products/${ID}`, { data: PRODUCT }],
  [['status', ID], `GET /products/${ID}/status`, { data: { product: PRODUCT, environments: [], tasks: null } }],
  [
    ['tasks', 'list', 'my-app'],
    'GET /tasks',
    { data: [{ id: 1, title: 'A task', status: 'done' }], page: { limit: 50, offset: 0, total: 1 } },
  ],
  [['credits'], 'GET /credits', { data: { balance: 5, reserved: 0, available: 5 } }],
  [['actions'], 'GET /actions', actionsBody()],
];

test('--json: stdout is exactly the answer of the API, one JSON document, and stderr is empty', async (t) => {
  for (const [argv, route, body] of READS) {
    const api = await fakeApi(t, { [route]: ok(body) });
    const out = await cli(t, [...argv, '--json'], { api, stdoutTTY: true });
    assert.equal(out.code, 0, argv.join(' '));
    assert.deepEqual(JSON.parse(out.stdout), body, argv.join(' '));
    assert.equal(out.stdout, `${JSON.stringify(body, null, 2)}\n`);
    assert.equal(out.stderr, '', argv.join(' '));
    assert.ok(!out.stdout.includes(ESC), 'JSON is never coloured, even on a terminal');
  }
});

test('--json for an action and for a write: the answer of that call', async (t) => {
  const answer = {
    data: { action: 'list_env_vars', result: { names: [{ name: 'A', secret: true }] }, summary: 'Listed' },
  };
  const created = { data: { id: 43, title: 'Do it', status: 'queued' } };
  const api = await fakeApi(t, {
    'GET /actions': ok(actionsBody()),
    'POST /actions/list_env_vars': ok(answer),
    'POST /tasks': ok(created, 201),
  });
  const action = await cli(t, ['env', 'list', 'my-app', '--json'], { api });
  assert.deepEqual(JSON.parse(action.stdout), answer);
  assert.equal(action.stderr, '');
  const write = await cli(t, ['tasks', 'create', 'my-app', 'Do it', '--json'], { api });
  assert.deepEqual(JSON.parse(write.stdout), created);
  assert.equal(write.stderr, '');
});

test('--json with --debug: the debug lines are on stderr, stdout is still only the JSON', async (t) => {
  const body = { data: { balance: 5, reserved: 0, available: 5 } };
  const api = await fakeApi(t, { 'GET /credits': ok(body, 200, { 'x-request-id': 'req-77' }) });
  const out = await cli(t, ['credits', '--json', '--debug'], { api });
  assert.deepEqual(JSON.parse(out.stdout), body);
  assert.match(out.stderr, /^\[debug\] GET \/credits -> 200 \(\d+ ms\) request-id=req-77\n$/);
});

test('colour: bold headings on a terminal only, never with NO_COLOR, TERM=dumb or a pipe', async (t) => {
  const api = await fakeApi(t, { 'GET /products': ok({ data: [PRODUCT], page: { total: 1 } }) });
  const onTerminal = await cli(t, ['products', 'list'], { api, stdoutTTY: true });
  assert.ok(onTerminal.stdout.startsWith(`${ESC}[1mSLUG`), 'a terminal gets a bold heading');
  assert.ok(
    onTerminal.stdout.includes(`ID${' '.repeat(34)}${ESC}[0m\n`) || onTerminal.stdout.includes(`ID${ESC}[0m\n`),
  );
  const plain = [
    await cli(t, ['products', 'list'], { api }),
    await cli(t, ['products', 'list'], { api, stdoutTTY: true, env: { NO_COLOR: '1' } }),
    await cli(t, ['products', 'list'], { api, stdoutTTY: true, env: { TERM: 'dumb' } }),
  ];
  for (const out of plain) {
    assert.ok(!out.stdout.includes(ESC));
    assert.ok(out.stdout.startsWith('SLUG'));
  }
  assert.equal(useColor({ isTTY: true }, {}), true);
  assert.equal(useColor({ isTTY: true }, { NO_COLOR: '' }), true, 'NO_COLOR counts when it is set to something');
  assert.equal(useColor({ isTTY: false }, {}), false);
});

test('errors: the code, the message and the request id of the API on stderr, stdout empty, exit 1', async (t) => {
  const cases = [
    [
      refusal(403, 'INSUFFICIENT_SCOPE', 'This action needs the scope billing:read.', 'req-403'),
      1,
      /error: This action needs the scope billing:read\.\n {2}code: INSUFFICIENT_SCOPE\n {2}status: 403\n {2}request id: req-403\n$/,
    ],
    [
      refusal(404, 'NOT_FOUND', 'Product not found', 'req-404'),
      1,
      /code: NOT_FOUND\n {2}status: 404\n {2}request id: req-404/,
    ],
    [
      refusal(402, 'INSUFFICIENT_CREDITS', 'Not enough credits.', 'req-402'),
      1,
      /code: INSUFFICIENT_CREDITS\n {2}status: 402/,
    ],
    [
      refusal(500, 'INTERNAL_ERROR', 'Something went wrong', 'req-500'),
      1,
      /code: INTERNAL_ERROR\n {2}status: 500\n {2}request id: req-500/,
    ],
    // the older shape some routes still answer: { error: "words", code }
    [
      { status: 402, body: { error: 'Plan allows 3 products', code: 'PLAN_PRODUCT_LIMIT' } },
      1,
      /error: Plan allows 3 products\n {2}code: PLAN_PRODUCT_LIMIT\n {2}status: 402\n$/,
    ],
    // no JSON at all (a proxy page): the status is the code, the request id comes from the header
    [
      { status: 502, text: '<html>Bad gateway</html>', headers: { 'x-request-id': 'req-edge' } },
      1,
      /error: The server answered 502\.\n {2}code: HTTP_502\n {2}status: 502\n {2}request id: req-edge\n$/,
    ],
    [
      {
        status: 429,
        body: { error: { code: 'RATE_LIMITED', message: 'Too many requests', details: [] }, retryAfter: 12 },
        headers: { 'retry-after': '12' },
      },
      1,
      /code: RATE_LIMITED\n {2}status: 429\n {2}hint: Try again in 12 s\.\n$/,
    ],
  ];
  for (const [answer, exit, words] of cases) {
    const api = await fakeApi(t, { 'GET /credits': answer });
    const out = await cli(t, ['credits'], { api });
    assert.equal(out.code, exit);
    assert.equal(out.stdout, '');
    assert.match(out.stderr, words);
    assert.equal(api.seen.length, 1, 'an answer of the API is never retried');
  }
});

test('a key the server does not accept is "not signed in": exit 2', async (t) => {
  for (const code of ['INVALID_API_KEY', 'AUTH_REQUIRED']) {
    const api = await fakeApi(t, { 'GET /products': refusal(401, code, 'Invalid or expired API key', 'req-401') });
    const out = await cli(t, ['products', 'list'], { api });
    assert.equal(out.code, 2);
    assert.match(
      out.stderr,
      new RegExp(`code: ${code}\\n {2}status: 401\\n {2}request id: req-401\\n {2}hint: Run "orkosi login"`),
    );
  }
});

test('--json errors: one JSON line on stderr with the same fields, stdout empty, same exit codes', async (t) => {
  const api = await fakeApi(t, {
    'GET /credits': {
      status: 403,
      body: {
        error: {
          code: 'INSUFFICIENT_SCOPE',
          message: 'Needs billing:read',
          details: [{ required: 'billing:read' }],
          requestId: 'req-9',
        },
      },
    },
    'GET /me': refusal(401, 'INVALID_API_KEY', 'Invalid or expired API key', 'req-401'),
  });
  const refused = await cli(t, ['credits', '--json'], { api });
  assert.equal(refused.code, 1);
  assert.equal(refused.stdout, '');
  assert.equal(refused.stderr.trimEnd().split('\n').length, 1);
  assert.deepEqual(JSON.parse(refused.stderr), {
    error: {
      code: 'INSUFFICIENT_SCOPE',
      message: 'Needs billing:read',
      status: 403,
      requestId: 'req-9',
      details: [{ required: 'billing:read' }],
      hint: null,
    },
  });
  const unsigned = await cli(t, ['whoami', '--json'], { api });
  assert.equal(unsigned.code, 2);
  assert.equal(JSON.parse(unsigned.stderr).error.code, 'INVALID_API_KEY');
  const usage = await cli(t, ['products', 'get', '--json'], { api });
  assert.equal(usage.code, 1);
  assert.equal(JSON.parse(usage.stderr).error.code, 'USAGE');
});

test('an error never carries the key, even when the server repeats it', async (t) => {
  const api = await fakeApi(t, {
    'GET /credits': refusal(400, 'BAD_REQUEST', `Bad header "Bearer ${KEY}" for key ${KEY}`, 'req-echo'),
  });
  for (const flags of [[], ['--json'], ['--debug']]) {
    const out = await cli(t, ['credits', ...flags], { api });
    assert.equal(out.code, 1);
    assert.ok(!out.stderr.includes(KEY) && !out.stdout.includes(KEY), flags.join(' '));
    assert.match(out.stderr, /\[redacted\]/);
  }
});

test('text from the API is printed without control characters or escape sequences', async (t) => {
  const evil = {
    ...PRODUCT,
    name: `My${ESC}[31m App${String.fromCharCode(7)}`,
    slug: `my-app${ESC}]0;title${String.fromCharCode(7)}`,
  };
  const api = await fakeApi(t, {
    'GET /products': ok({ data: [evil], page: { total: 1 } }),
    'GET /actions': ok(actionsBody()),
    'POST /actions/get_build_log': actionAnswer('get_build_log', {
      log: `line 1\n${ESC}[1mline 2${ESC}[0m\r\n\tline 3`,
    }),
  });
  const list = await cli(t, ['products', 'list'], { api });
  assert.ok(!list.stdout.includes(ESC) && !list.stdout.includes(String.fromCharCode(7)));
  assert.match(list.stdout, /\nmy-app\]0;title {2}My App {2}active/);
  const log = await cli(t, ['logs', 'build', 'my-app'], { api });
  assert.equal(log.stdout, 'log:\n  line 1\n  line 2\n   line 3\n');
});

test('clean, cell and shortDate', () => {
  assert.equal(clean(`a${ESC}[31mb${ESC}[0m\nc\td`), 'ab c d');
  assert.equal(clean('a\nb', true), 'a\nb');
  assert.equal(clean(null), '');
  assert.equal(cell(null), '-');
  assert.equal(cell(''), '-');
  assert.equal(cell(0), '0');
  assert.equal(cell(false), 'false');
  assert.equal(cell({ a: 1 }), '{"a":1}');
  assert.equal(cell('x'.repeat(50), 10), 'xxxxxxx...');
  assert.equal(shortDate('2026-11-18T01:42:10.000Z'), '2026-11-18 01:42');
  assert.equal(shortDate(null), '-');
  assert.equal(shortDate('yesterday'), 'yesterday');
});

test('table and keyValues: columns as wide as their widest cell, no trailing spaces', () => {
  const rows = [
    { a: 'x', b: 'long value' },
    { a: 'longer', b: null },
  ];
  assert.equal(
    table(
      [
        { title: 'A', key: 'a' },
        { title: 'B', get: (r) => r.b },
      ],
      rows,
    ),
    'A       B\nx       long value\nlonger  -',
  );
  assert.equal(
    keyValues([
      ['Name', 'My App'],
      ['Id', 7],
      ['Skipped', undefined],
      ['Empty', null],
    ]),
    'Name   My App\nId     7\nEmpty  -',
  );
});

test('renderValue: alike rows as a table, a record as lines, a log as it is, anything else nested', () => {
  assert.equal(renderValue('plain'), 'plain');
  assert.equal(renderValue(null), '-');
  assert.equal(renderValue([]), '(none)');
  assert.equal(renderValue(['a', 'b']), '- a\n- b');
  assert.equal(
    renderValue([
      { name: 'A', secret: true },
      { name: 'B', secret: false },
    ]),
    'NAME  SECRET\nA     true\nB     false',
  );
  assert.equal(renderValue({ ok: true, count: 2, note: null }), 'ok: true\ncount: 2\nnote: -');
  assert.equal(renderValue({ log: 'one\ntwo' }), 'log:\n  one\n  two');
  assert.equal(
    renderValue({ builds: [{ environment: 'dev', error_lines: ['ERROR in a.js', 'ERROR in b.js'] }] }),
    'builds:\n  - environment: dev\n    error_lines:\n      - ERROR in a.js\n      - ERROR in b.js',
  );
  const wide = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`k${i}`, i]));
  assert.match(renderValue([wide, wide]), /^- k0: 0\n {2}k1: 1/, 'more columns than fit a screen become records');
});
