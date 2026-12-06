/**
 * The commands that are one read or one write of the public API, each against the fake server: the method, the
 * path, the query, the headers and the body that leave, and what a person is shown.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

// The command line is CommonJS (it must start on a bare Node.js without a build); the suites are node:test modules.
const require = createRequire(import.meta.url);
const { cli, fakeApi, ok, refusal, KEY } = require('./helpers');

const ID = '8036a080-05d7-49f4-b932-4a25779d355b';
const PRODUCT = {
  id: ID,
  slug: 'my-app',
  name: 'My App',
  description: 'A shop',
  status: 'active',
  app_type: 'web',
  product_type: null,
  lifecycle: 'live',
  provisioning_status: 'ready',
  url: 'https://my-app.orkosi.app',
  created_at: '2026-11-01T09:30:00.000Z',
  updated_at: '2026-11-17T18:05:00.000Z',
};
const OTHER = { ...PRODUCT, id: '11111111-2222-4333-8444-555555555555', slug: 'other', name: 'Other Thing', url: null };
const LIST = { data: [PRODUCT, OTHER], page: { limit: 50, offset: 0, total: 2 } };

test('every request carries the key as a Bearer token, asks for JSON and names the tool', async (t) => {
  const api = await fakeApi(t, { 'GET /credits': ok({ data: { balance: 10, reserved: 0, available: 10 } }) });
  await cli(t, ['credits'], { api });
  const { headers } = api.seen[0];
  assert.equal(headers.authorization, `Bearer ${KEY}`);
  assert.equal(headers.accept, 'application/json');
  assert.equal(headers['user-agent'], `orkosi-cli/${require('../package.json').version}`);
  assert.equal(headers['content-type'], undefined, 'a GET has no body and says so');
});

test('products list: GET /products with the filters, a table for a person', async (t) => {
  const api = await fakeApi(t, { 'GET /products': ok(LIST) });
  const out = await cli(t, ['products', 'list'], { api });
  assert.equal(out.code, 0);
  assert.deepEqual(
    api.seen.map((c) => [c.method, c.path, c.query]),
    [['GET', '/products', {}]],
  );
  const lines = out.stdout.trimEnd().split('\n');
  assert.deepEqual(
    lines.map((line) => line.split(/ {2,}/)),
    [
      ['SLUG', 'NAME', 'STATUS', 'LIFECYCLE', 'URL', 'ID'],
      ['my-app', 'My App', 'active', 'live', 'https://my-app.orkosi.app', ID],
      ['other', 'Other Thing', 'active', 'live', '-', OTHER.id],
    ],
  );
  assert.equal(lines[1], `my-app  My App       active  live       https://my-app.orkosi.app  ${ID}`);
  const columnOfId = lines.map((line) => line.lastIndexOf('  ') + 2);
  assert.equal(new Set(columnOfId).size, 1, 'the columns line up');

  await cli(t, ['products', 'list', '--status', 'paused', '--limit', '10', '--offset', '20'], { api });
  assert.deepEqual(api.seen[1].query, { status: 'paused', limit: '10', offset: '20' });
});

test('products list: an empty workspace says so; a longer list says how to see the rest (on stderr)', async (t) => {
  const api = await fakeApi(t, { 'GET /products': ok({ data: [], page: { limit: 50, offset: 0, total: 0 } }) });
  assert.equal((await cli(t, ['products', 'list'], { api })).stdout, 'No products.\n');
  api.routes['GET /products'] = ok({ data: [PRODUCT], page: { limit: 1, offset: 0, total: 7 } });
  const more = await cli(t, ['products', 'list', '--limit', '1'], { api });
  assert.match(more.stderr, /Showing 1 of 7; use --limit and --offset for the rest\./);
});

test('products get by id: one request, GET /products/<id>', async (t) => {
  const api = await fakeApi(t, { [`GET /products/${ID}`]: ok({ data: PRODUCT }) });
  const out = await cli(t, ['products', 'get', ID], { api });
  assert.equal(out.code, 0);
  assert.deepEqual(
    api.seen.map((c) => `${c.method} ${c.path}`),
    [`GET /products/${ID}`],
  );
  assert.match(out.stdout, /^Name {10}My App\nSlug {10}my-app\nId {12}8036a080-/);
  assert.match(out.stdout, /URL {11}https:\/\/my-app\.orkosi\.app/);
  assert.match(out.stdout, /Created {7}2026-11-01 09:30/);
});

test("products get by slug or by name: found in the key's own list, then read by its id", async (t) => {
  const api = await fakeApi(t, { 'GET /products': ok(LIST), [`GET /products/${ID}`]: ok({ data: PRODUCT }) });
  for (const ref of ['my-app', 'my app']) {
    api.seen.length = 0;
    const out = await cli(t, ['products', 'get', ref, '--json'], { api });
    assert.equal(out.code, 0, ref);
    assert.deepEqual(
      api.seen.map((c) => [c.method, c.path, c.query]),
      [
        ['GET', '/products', { limit: '200', offset: '0' }],
        ['GET', `/products/${ID}`, {}],
      ],
    );
    assert.deepEqual(JSON.parse(out.stdout), { data: PRODUCT });
  }
});

test('a product on a later page of the list is still found', async (t) => {
  const filler = Array.from({ length: 200 }, (_, i) => ({ ...OTHER, id: `id-${i}`, slug: `filler-${i}` }));
  const api = await fakeApi(t, {
    'GET /products': (call) =>
      ok(
        call.query.offset === '0'
          ? { data: filler, page: { limit: 200, offset: 0, total: 201 } }
          : { data: [PRODUCT], page: { limit: 200, offset: 200, total: 201 } },
      ),
    [`GET /products/${ID}/status`]: ok({ data: { product: PRODUCT, environments: [], tasks: null } }),
  });
  const out = await cli(t, ['status', 'my-app'], { api });
  assert.equal(out.code, 0);
  assert.deepEqual(
    api.seen.map((c) => c.query.offset),
    ['0', '200', undefined],
  );
  assert.match(out.stdout, /Not hosted yet: no environment\./);
});

test('a product nobody has: exit 1, NOT_FOUND, and the product is never asked for by a guessed id', async (t) => {
  const api = await fakeApi(t, { 'GET /products': ok(LIST) });
  const out = await cli(t, ['products', 'get', 'nope'], { api });
  assert.equal(out.code, 1);
  assert.match(
    out.stderr,
    /error: No product "nope" in this workspace\.\n {2}code: NOT_FOUND\n {2}hint: Run "orkosi products list"/,
  );
  assert.equal(api.seen.length, 1);
});

test('status: GET /products/<id>/status, the environments with their last deploy, the tasks', async (t) => {
  const body = {
    data: {
      product: PRODUCT,
      environments: [
        {
          id: 1,
          env: 'dev',
          status: 'live',
          health: 'healthy',
          hostname: 'my-app-dev.orkosi.app',
          paused_reason: null,
          deployments: [
            {
              id: 9,
              status: 'live',
              commit_message: 'Add pricing page',
              error: null,
              created_at: '2026-11-17T10:00:00.000Z',
            },
          ],
        },
        {
          id: 2,
          env: 'prod',
          status: 'failed',
          health: null,
          hostname: 'my-app.orkosi.app',
          paused_reason: null,
          deployments: [
            {
              id: 8,
              status: 'failed',
              commit_message: 'Release',
              error: 'Build failed: exit 1',
              created_at: '2026-11-16T08:15:00.000Z',
            },
          ],
        },
      ],
      tasks: { total: 12, open: 3, by_status: { in_progress: 1, review: 2, done: 9 }, recent: [] },
    },
  };
  const api = await fakeApi(t, { [`GET /products/${ID}/status`]: ok(body) });
  const out = await cli(t, ['status', ID], { api });
  assert.equal(out.code, 0);
  assert.deepEqual(
    api.seen.map((c) => `${c.method} ${c.path}`),
    [`GET /products/${ID}/status`],
  );
  assert.match(
    out.stdout,
    /^My App \(my-app\): active\nhttps:\/\/my-app\.orkosi\.app\n\nENVIRONMENT {2}STATUS {2}HEALTH {3}ADDRESS/,
  );
  assert.match(
    out.stdout,
    /\ndev {10}live {4}healthy {2}my-app-dev\.orkosi\.app {2}live {9}2026-11-17 10:00 {2}Add pricing page\n/,
  );
  assert.match(out.stdout, /\nprod {9}failed {2}- {8}my-app\.orkosi\.app {6}failed {7}2026-11-16 08:15 {2}Release\n/);
  assert.match(out.stdout, /\nprod failed: Build failed: exit 1\n/);
  assert.match(out.stdout, /\nTasks: 12 in all, 3 open \(in_progress 1, review 2, done 9\)\n$/);

  const json = await cli(t, ['status', ID, '--json'], { api });
  assert.deepEqual(JSON.parse(json.stdout), body);
});

test('tasks list: GET /tasks for the product, with the filters', async (t) => {
  const tasks = [
    {
      id: 42,
      title: 'Add a pricing page',
      status: 'in_progress',
      product_slug: 'my-app',
      current_step: 'building',
      created_at: '2026-11-17T10:00:00Z',
    },
    {
      id: 41,
      title: 'Fix the footer',
      status: 'done',
      product_slug: 'my-app',
      current_step: null,
      created_at: '2026-11-16T10:00:00Z',
    },
  ];
  const api = await fakeApi(t, { 'GET /tasks': ok({ data: tasks, page: { limit: 50, offset: 0, total: 2 } }) });
  const out = await cli(t, ['tasks', 'list', 'my-app', '--status', 'in_progress', '--limit', '5'], { api });
  assert.equal(out.code, 0);
  assert.deepEqual(
    api.seen.map((c) => [c.method, c.path, c.query]),
    [['GET', '/tasks', { product_id: 'my-app', status: 'in_progress', limit: '5' }]],
  );
  const lines = out.stdout.trimEnd().split('\n');
  assert.match(lines[0], /^ID {2}STATUS {7}PRODUCT {2}STEP {6}CREATED {11}TITLE$/);
  assert.match(lines[1], /^42 {2}in_progress {2}my-app {3}building {2}2026-11-17 10:00 {2}Add a pricing page$/);
  assert.match(lines[2], /^41 {2}done {9}my-app {3}- {9}2026-11-16 10:00 {2}Fix the footer$/);

  await cli(t, ['tasks', 'list'], { api });
  assert.deepEqual(api.seen[1].query, {}, 'without a product: every task the key can see');
});

test('tasks create: POST /tasks with the title and the product, as JSON', async (t) => {
  const created = { id: 43, title: 'Add a pricing page with three plans', status: 'queued', product_slug: 'my-app' };
  const api = await fakeApi(t, { 'POST /tasks': ok({ data: created }, 201) });
  const out = await cli(t, ['tasks', 'create', 'my-app', 'Add a pricing page with three plans'], { api });
  assert.equal(out.code, 0);
  assert.equal(api.seen.length, 1);
  assert.equal(api.seen[0].method, 'POST');
  assert.equal(api.seen[0].path, '/tasks');
  assert.equal(api.seen[0].headers['content-type'], 'application/json');
  assert.deepEqual(api.seen[0].body, { title: 'Add a pricing page with three plans', product_id: 'my-app' });
  assert.equal(out.stdout, 'Created task 43: Add a pricing page with three plans (queued)\n');

  const detailed = await cli(
    t,
    ['tasks', 'create', 'my-app', 'Fix it', '--description', 'The form accepts nothing.', '--json'],
    { api },
  );
  assert.deepEqual(api.seen[1].body, {
    title: 'Fix it',
    product_id: 'my-app',
    description: 'The form accepts nothing.',
  });
  assert.deepEqual(JSON.parse(detailed.stdout), { data: created });
});

test('tasks create refused by the API: exit 1 with its code, message and request id; sent once', async (t) => {
  const api = await fakeApi(t, {
    'POST /tasks': refusal(
      409,
      'DUPLICATE_TASK',
      'A very similar open task already exists for this product: #41 "Fix it".',
      'req-dup',
    ),
  });
  const out = await cli(t, ['tasks', 'create', 'my-app', 'Fix it'], { api });
  assert.equal(out.code, 1);
  assert.equal(out.stdout, '');
  assert.match(
    out.stderr,
    /error: A very similar open task already exists.*\n {2}code: DUPLICATE_TASK\n {2}status: 409\n {2}request id: req-dup\n/,
  );
  assert.equal(api.seen.length, 1);
});

test('credits: GET /credits, the three numbers', async (t) => {
  const body = { data: { balance: 2000, reserved: 150, available: 1850, balance_cents: 2000, reserved_by: [] } };
  const api = await fakeApi(t, { 'GET /credits': ok(body) });
  const out = await cli(t, ['credits'], { api });
  assert.equal(out.code, 0);
  assert.deepEqual(
    api.seen.map((c) => `${c.method} ${c.path}`),
    ['GET /credits'],
  );
  assert.equal(out.stdout, 'Balance    2000\nReserved   150\nAvailable  1850\n');
});
