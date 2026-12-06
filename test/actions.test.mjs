/**
 * The commands that run a bridged action: GET /actions first (what this server offers), then POST /actions/<name>
 * with the input built from the action's own schema. Covers the four hosting commands of today, the ten named after
 * the hosting actions being added, the generic "orkosi action", and what happens when the server does not offer one.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

// The command line is CommonJS (it must start on a bare Node.js without a build); the suites are node:test modules.
const require = createRequire(import.meta.url);
const { COMMANDS } = require('../lib/commands');
const { buildInput, fieldFor } = require('../lib/actions');
const {
  cli,
  fakeApi,
  ok,
  refusal,
  piped,
  terminal,
  actionRow,
  actionsBody,
  actionAnswer,
  ACTIONS,
} = require('./helpers');

const text = { type: 'string' };

/** A fake server that offers `rows` and answers every action with `result`. */
async function apiWith(t, rows = ACTIONS, result = { ok: true }) {
  const routes = { 'GET /actions': ok(actionsBody(rows)) };
  for (const row of rows) routes[`POST /actions/${row.name}`] = actionAnswer(row.name, result, `Ran ${row.name}`);
  return fakeApi(t, routes);
}

/** [the words after "orkosi", the action it must run, the input that must leave] */
const CASES = [
  [['deploy', 'my-app'], 'deploy_product', { product_slug: 'my-app', environment: 'dev' }],
  [
    ['deploy', 'my-app', '--env', 'production'],
    'deploy_product',
    { product_slug: 'my-app', environment: 'production' },
  ],
  [['promote', 'my-app'], 'promote_to_production', { product_slug: 'my-app' }],
  [['logs', 'build', 'my-app'], 'get_build_log', { product_slug: 'my-app' }],
  [['logs', 'build', 'my-app', '--env', 'dev'], 'get_build_log', { product_slug: 'my-app', environment: 'dev' }],
  [['env', 'list', 'my-app'], 'list_env_vars', { product: 'my-app' }],
  // the ten named after the hosting actions
  [['deployments', 'list', 'my-app'], 'list_deployments', { product_slug: 'my-app' }],
  [
    ['deployments', 'list', 'my-app', '--env', 'dev', '--limit', '5'],
    'list_deployments',
    { product_slug: 'my-app', environment: 'dev', limit: 5 },
  ],
  [['rollback', 'my-app', '--env', 'dev'], 'rollback_deployment', { product_slug: 'my-app', environment: 'dev' }],
  [
    ['rollback', 'my-app', '412', '--env', 'production'],
    'rollback_deployment',
    { product_slug: 'my-app', deployment_id: 412, environment: 'production' },
  ],
  [['logs', 'runtime', 'my-app'], 'get_runtime_logs', { product_slug: 'my-app' }],
  [
    [
      'logs',
      'runtime',
      'my-app',
      '--lines',
      '200',
      '--env',
      'dev',
      '--minutes',
      '60',
      '--filter',
      '/api/checkout',
      '--errors-only',
    ],
    'get_runtime_logs',
    { product_slug: 'my-app', environment: 'dev', lines: 200, minutes: 60, filter: '/api/checkout', errors_only: true },
  ],
  [['metrics', 'my-app'], 'get_hosting_metrics', { product_slug: 'my-app' }],
  [
    ['metrics', 'my-app', '--range', '7d', '--env', 'dev'],
    'get_hosting_metrics',
    { product_slug: 'my-app', environment: 'dev', range: '7d' },
  ],
  [
    ['env', 'set', 'my-app', 'API_BASE_URL', 'https://api.example.com', '--env', 'production'],
    'set_env_var',
    { product_slug: 'my-app', key: 'API_BASE_URL', value: 'https://api.example.com', environment: 'production' },
  ],
  [
    ['env', 'unset', 'my-app', 'OLD_FLAG', '--env', 'dev'],
    'delete_env_var',
    { product_slug: 'my-app', key: 'OLD_FLAG', environment: 'dev' },
  ],
  [['domains', 'list', 'my-app'], 'list_domains', { product_slug: 'my-app' }],
  [
    ['domains', 'add', 'my-app', 'www.example.com'],
    'add_domain',
    { product_slug: 'my-app', domain: 'www.example.com' },
  ],
  [
    ['domains', 'add', 'my-app', 'www.example.com', '--env', 'dev'],
    'add_domain',
    { product_slug: 'my-app', domain: 'www.example.com', environment: 'dev' },
  ],
  [['pause', 'my-app', '--env', 'dev'], 'pause_hosting', { product_slug: 'my-app', environment: 'dev' }],
  [
    ['resume', 'my-app', '--env', 'production'],
    'resume_hosting',
    { product_slug: 'my-app', environment: 'production' },
  ],
];

test('each action command reads GET /actions, then posts the mapped input to POST /actions/<name>', async (t) => {
  const api = await apiWith(t);
  for (const [argv, action, input] of CASES) {
    api.seen.length = 0;
    const out = await cli(t, argv, { api });
    assert.equal(out.code, 0, `orkosi ${argv.join(' ')}: ${out.stderr}`);
    assert.deepEqual(
      api.seen.map((c) => `${c.method} ${c.path}`),
      ['GET /actions', `POST /actions/${action}`],
      `orkosi ${argv.join(' ')}`,
    );
    assert.deepEqual(api.seen[1].body, { input }, `orkosi ${argv.join(' ')}`);
    assert.equal(api.seen[1].headers['content-type'], 'application/json');
    assert.equal(out.stdout, 'ok: true\n');
  }
});

test('every action command of the table is covered above, and the ten hosting names are all there', () => {
  const covered = new Set(CASES.map(([, action]) => action));
  const backed = COMMANDS.filter((c) => c.action);
  for (const command of backed)
    assert.ok(covered.has(command.action), `"${command.name}" (${command.action}) has a case`);
  const names = new Map(backed.map((c) => [c.action, c.name]));
  assert.deepEqual(
    [
      'list_deployments',
      'rollback_deployment',
      'get_runtime_logs',
      'get_hosting_metrics',
      'set_env_var',
      'delete_env_var',
      'list_domains',
      'add_domain',
      'pause_hosting',
      'resume_hosting',
    ].map((action) => names.get(action)),
    [
      'deployments list',
      'rollback',
      'logs runtime',
      'metrics',
      'env set',
      'env unset',
      'domains list',
      'domains add',
      'pause',
      'resume',
    ],
  );
});

test('an action the server does not offer: exit 1 in words, after GET /actions and without a POST', async (t) => {
  const offered = ACTIONS.filter((a) => !['rollback_deployment', 'get_runtime_logs', 'pause_hosting'].includes(a.name));
  const api = await apiWith(t, offered);
  const cases = [
    [['rollback', 'my-app', '--env', 'dev', '--yes'], 'rollback_deployment', 'rollback'],
    [['logs', 'runtime', 'my-app'], 'get_runtime_logs', 'logs runtime'],
    [['pause', 'my-app', '--env', 'dev'], 'pause_hosting', 'pause'],
  ];
  for (const [argv, action, command] of cases) {
    api.seen.length = 0;
    const out = await cli(t, argv, { api });
    assert.equal(out.code, 1, argv.join(' '));
    assert.equal(out.stdout, '');
    assert.ok(
      out.stderr.startsWith(
        `error: This Orkosi server does not offer the action "${action}", which "orkosi ${command}" needs.\n  code: ACTION_NOT_OFFERED\n  hint: Run "orkosi actions" to see what it offers.\n`,
      ),
      out.stderr,
    );
    assert.deepEqual(
      api.seen.map((c) => `${c.method} ${c.path}`),
      ['GET /actions'],
    );
  }
  const generic = await cli(t, ['action', 'made_up_action', '--input', '{}'], { api });
  assert.equal(generic.code, 1);
  assert.match(generic.stderr, /does not offer the action "made_up_action"\.\n {2}code: ACTION_NOT_OFFERED/);
  assert.equal(api.made('POST', '/actions/made_up_action').length, 0);

  const asJson = await cli(t, ['pause', 'my-app', '--json'], { api });
  assert.equal(asJson.stdout, '');
  assert.equal(JSON.parse(asJson.stderr).error.code, 'ACTION_NOT_OFFERED');
});

test('an action this key may not run: exit 1 naming the scope, without a POST', async (t) => {
  const rows = ACTIONS.map((a) => (a.name === 'deploy_product' ? { ...a, allowed: false } : a));
  const api = await apiWith(t, rows);
  const out = await cli(t, ['deploy', 'my-app', '--yes'], { api });
  assert.equal(out.code, 1);
  assert.match(
    out.stderr,
    /This API key may not run "deploy_product": it needs the scope workspace:write\.\n {2}code: INSUFFICIENT_SCOPE/,
  );
  assert.deepEqual(
    api.seen.map((c) => `${c.method} ${c.path}`),
    ['GET /actions'],
  );
});

test('a server without the actions endpoint says so instead of a bare 404', async (t) => {
  const api = await fakeApi(t, {});
  const out = await cli(t, ['env', 'list', 'my-app'], { api });
  assert.equal(out.code, 1);
  assert.match(
    out.stderr,
    /This Orkosi server does not offer actions \(GET \/actions answered 404\)\.\n {2}code: ACTIONS_NOT_AVAILABLE\n {2}status: 404\n {2}request id: req-404/,
  );
});

test('the arguments follow the schema the server gives, not a spelling this tool assumes', async (t) => {
  // the same two actions with the product under another name, and one that takes any field
  const rows = [
    actionRow('list_domains', 'read', { product: text }),
    actionRow('add_domain', 'write', { app: text, hostname: text }),
    { ...actionRow('pause_hosting', 'write'), input_schema: { type: 'object' } },
  ];
  const api = await apiWith(t, rows);
  await cli(t, ['domains', 'list', 'my-app'], { api });
  assert.deepEqual(api.made('POST', '/actions/list_domains')[0].body, { input: { product: 'my-app' } });
  await cli(t, ['domains', 'add', 'my-app', 'www.example.com'], { api });
  assert.deepEqual(api.made('POST', '/actions/add_domain')[0].body, {
    input: { app: 'my-app', hostname: 'www.example.com' },
  });
  await cli(t, ['pause', 'my-app'], { api });
  assert.deepEqual(
    api.made('POST', '/actions/pause_hosting')[0].body,
    { input: { product_slug: 'my-app' } },
    'an open schema gets the usual name',
  );

  assert.equal(fieldFor({ properties: { product: text }, additionalProperties: false }, 'product'), 'product');
  assert.equal(fieldFor({ properties: { other: text }, additionalProperties: false }, 'product'), null);
  assert.equal(fieldFor({ properties: { other: text } }, 'product'), 'product_slug');
});

test('an argument the action has no field for, and a field the action requires: said before anything is sent', async (t) => {
  const rows = [
    actionRow('resume_hosting', 'write', { product_slug: text }),
    actionRow('rollback_deployment', 'confirm', { product_slug: text, deployment_id: text, reason: text }, ['reason']),
  ];
  const api = await apiWith(t, rows);
  const noField = await cli(t, ['resume', 'my-app', '--env', 'dev'], { api });
  assert.equal(noField.code, 1);
  assert.match(
    noField.stderr,
    /The action "resume_hosting" takes no environment on this server \(its input: product_slug\)\./,
  );
  assert.match(noField.stderr, /hint: Run it with: orkosi action resume_hosting --input '<json>'/);

  const missing = await cli(t, ['rollback', 'my-app', 'dep-1'], { api });
  assert.equal(missing.code, 1);
  assert.match(
    missing.stderr,
    /The action "rollback_deployment" also needs: reason\.\n {2}code: USAGE\n {2}hint: Pass --input '\{"reason": \.\.\.\}'\n$/,
  );
  assert.equal(api.seen.filter((c) => c.method === 'POST').length, 0);

  const given = await cli(t, ['rollback', 'my-app', 'dep-1', '--input', '{"reason":"bad release"}', '--yes'], { api });
  assert.equal(given.code, 0, given.stderr);
  assert.deepEqual(api.made('POST', '/actions/rollback_deployment')[0].body, {
    input: { reason: 'bad release', product_slug: 'my-app', deployment_id: 'dep-1' },
  });
});

test('buildInput: a number field gets a number, a wrong one is refused, an argument wins over --input', () => {
  const row = actionRow('get_runtime_logs', 'read', {
    product_slug: text,
    lines: { type: 'integer' },
    follow: { type: 'boolean' },
  });
  assert.deepEqual(buildInput(row, { product: 'a', lines: '50' }), { product_slug: 'a', lines: 50 });
  assert.throws(() => buildInput(row, { product: 'a', lines: 'many' }), /lines must be a whole number, got "many"/);
  assert.throws(() => buildInput(row, { product: 'a', lines: '1.5' }), /lines must be a whole number/);
  assert.deepEqual(buildInput(row, { product: 'a' }, { product_slug: 'b', follow: true }), {
    product_slug: 'a',
    follow: true,
  });
  // a default applies only when the action has that field and nobody set it
  const deploy = ACTIONS.find((a) => a.name === 'deploy_product');
  assert.deepEqual(buildInput(deploy, { product: 'a' }, {}, { environment: 'dev' }), {
    product_slug: 'a',
    environment: 'dev',
  });
  assert.deepEqual(buildInput(deploy, { product: 'a' }, { environment: 'production' }, { environment: 'dev' }), {
    environment: 'production',
    product_slug: 'a',
  });
  assert.deepEqual(buildInput(row, { product: 'a' }, {}, { environment: 'dev' }), { product_slug: 'a' });
});

test('action <name> --input: the escape hatch posts the JSON as the input of any offered action', async (t) => {
  const api = await apiWith(t, ACTIONS, {
    steps: [
      { step: 'logo', status: 'done' },
      { step: 'domain', status: 'open' },
    ],
  });
  const out = await cli(t, ['action', 'get_launch_checklist', '--input', '{"product_slug":"my-app"}'], { api });
  assert.equal(out.code, 0);
  assert.deepEqual(
    api.seen.map((c) => `${c.method} ${c.path}`),
    ['GET /actions', 'POST /actions/get_launch_checklist'],
  );
  assert.deepEqual(api.seen[1].body, { input: { product_slug: 'my-app' } });
  assert.equal(out.stdout, 'steps:\n  STEP    STATUS\n  logo    done\n  domain  open\n');

  const bare = await cli(t, ['action', 'list_domains'], { api });
  assert.equal(bare.code, 0);
  assert.deepEqual(api.made('POST', '/actions/list_domains')[0].body, { input: {} });
});

test('an action the API refuses: its code, message and request id, exit 1', async (t) => {
  const api = await apiWith(t);
  api.routes['POST /actions/get_build_log'] = refusal(404, 'NO_BUILDS', 'No builds found for "my-app".', 'req-nb');
  const out = await cli(t, ['logs', 'build', 'my-app'], { api });
  assert.equal(out.code, 1);
  assert.equal(out.stdout, '');
  assert.match(
    out.stderr,
    /error: No builds found for "my-app"\.\n {2}code: NO_BUILDS\n {2}status: 404\n {2}request id: req-nb\n/,
  );
});

test('env set without a value: read without being shown (piped or typed), sent as the value, never printed', async (t) => {
  const api = await apiWith(t, ACTIONS, { ok: true, key: 'PARTNER_TOKEN' });
  const secret = 'value-typed-never-print-me';
  const words = ['env', 'set', 'my-app', 'PARTNER_TOKEN', '--env', 'dev'];
  const fromPipe = await cli(t, words, { api, stdin: piped(`${secret}\n`) });
  assert.equal(fromPipe.code, 0, fromPipe.stderr);
  assert.deepEqual(api.made('POST', '/actions/set_env_var')[0].body, {
    input: { product_slug: 'my-app', key: 'PARTNER_TOKEN', environment: 'dev', value: secret },
  });
  assert.ok(!fromPipe.stdout.includes(secret) && !fromPipe.stderr.includes(secret));

  const stdin = terminal(`${secret}\r`);
  const typed = await cli(t, words, { api, stdin });
  assert.equal(typed.code, 0);
  assert.deepEqual(stdin.rawModes, [true, false]);
  assert.equal(typed.stderr, 'Value of PARTNER_TOKEN (not shown): \n');
  assert.equal(api.made('POST', '/actions/set_env_var')[1].body.input.value, secret);

  // a server that repeats the value in a refusal still does not get it onto the screen
  api.routes['POST /actions/set_env_var'] = refusal(400, 'INVALID_INPUT', `value "${secret}" looks like a secret`);
  const echoed = await cli(t, words, { api, stdin: piped(secret) });
  assert.equal(echoed.code, 1);
  assert.match(echoed.stderr, /error: value "\[redacted\]" looks like a secret/);
  assert.ok(!echoed.stderr.includes(secret));

  const none = await cli(t, words, { api, stdin: piped('') });
  assert.equal(none.code, 1);
  assert.match(none.stderr, /No value given\./);
});

test('env set NAME=value in one word is the name and the value; an "=" inside the value is kept; nothing is asked', async (t) => {
  const api = await apiWith(t, ACTIONS, { ok: true, key: 'API_BASE_URL' });
  const stdin = piped('');
  const joined = await cli(t, ['env', 'set', 'my-app', 'API_BASE_URL=https://api.example.com/?a=b', '--env', 'dev'], {
    api,
    stdin,
  });
  assert.equal(joined.code, 0, joined.stderr);
  assert.deepEqual(api.made('POST', '/actions/set_env_var')[0].body, {
    input: { product_slug: 'my-app', key: 'API_BASE_URL', environment: 'dev', value: 'https://api.example.com/?a=b' },
  });
  // NAME= sets the empty value on purpose; NAME then a separate value still reads the value as written, "=" included
  await cli(t, ['env', 'set', 'my-app', 'EMPTY_ON_PURPOSE=', '--env', 'dev'], { api, stdin: piped('') });
  assert.deepEqual(api.made('POST', '/actions/set_env_var')[1].body.input, {
    product_slug: 'my-app',
    key: 'EMPTY_ON_PURPOSE',
    environment: 'dev',
    value: '',
  });
  await cli(t, ['env', 'set', 'my-app', 'FORMULA', 'a=b', '--env', 'dev'], { api, stdin: piped('') });
  const split = api.made('POST', '/actions/set_env_var')[2].body.input;
  assert.equal(split.key, 'FORMULA');
  assert.equal(split.value, 'a=b');
});

test('a change to the hosting names its environment: without --env it stops with the flag to pass, before any prompt', async (t) => {
  const api = await apiWith(t);
  const cases = [
    [['pause', 'my-app'], 'pause_hosting', 'environment'],
    [['resume', 'my-app', '--yes'], 'resume_hosting', 'environment'],
    [['rollback', 'my-app', '412'], 'rollback_deployment', 'environment'],
    [['env', 'unset', 'my-app', 'OLD_FLAG'], 'delete_env_var', 'environment'],
    [['env', 'set', 'my-app', 'FLAG', 'true'], 'set_env_var', 'environment'],
  ];
  for (const [argv, action, field] of cases) {
    const out = await cli(t, argv, { api });
    assert.equal(out.code, 1, argv.join(' '));
    assert.equal(
      out.stderr,
      `error: The action "${action}" also needs: ${field}.\n  code: USAGE\n  hint: Pass --env dev or --env production\n`,
      argv.join(' '),
    );
  }
  // the value is not asked for when the rest of the command line is already wrong
  const stdin = terminal('typed-value\r');
  const early = await cli(t, ['env', 'set', 'my-app', 'FLAG'], { api, stdin });
  assert.equal(early.code, 1);
  assert.deepEqual(stdin.rawModes, [], 'no prompt was opened');
  assert.ok(!early.stderr.includes('not shown'));
  assert.match(early.stderr, /also needs: environment\./);
  assert.equal(api.seen.filter((c) => c.method === 'POST').length, 0, 'nothing was sent');

  // a wrong type is said in words too
  const wrong = await cli(t, ['rollback', 'my-app', 'latest', '--env', 'dev'], { api });
  assert.equal(wrong.code, 1);
  assert.match(wrong.stderr, /deployment_id must be a whole number, got "latest"\./);
});

test('actions: what the server offers, as a table, as JSON, and one in detail', async (t) => {
  const rows = [
    actionRow(
      'deploy_product',
      'confirm',
      {
        product_slug: { type: 'string', description: 'Product slug' },
        environment: { type: 'string', enum: ['dev', 'production'] },
      },
      ['environment'],
    ),
    actionRow('get_plan', 'read', {}, [], { allowed: false }),
  ];
  const api = await apiWith(t, rows);
  const list = await cli(t, ['actions'], { api });
  assert.equal(list.code, 0);
  assert.deepEqual(
    list.stdout
      .trimEnd()
      .split('\n')
      .map((line) => line.split(/ {2,}/)),
    [
      ['NAME', 'KIND', 'ALLOWED', 'WHAT IT DOES'],
      ['deploy_product', 'confirm', 'yes', 'Title of deploy_product'],
      ['get_plan', 'read', 'no', 'Title of get_plan'],
    ],
  );
  assert.deepEqual(JSON.parse((await cli(t, ['actions', '--json'], { api })).stdout), actionsBody(rows));

  const one = await cli(t, ['actions', 'deploy_product'], { api });
  assert.match(
    one.stdout,
    /^deploy_product: Title of deploy_product\nKind: confirm; needs the scope workspace:write; this key may run it: yes\n/,
  );
  assert.ok(
    one.stdout.endsWith(
      [
        '\nWhat deploy_product does.\n',
        'FIELD         TYPE              REQUIRED  MEANING',
        'product_slug  string            no        Product slug',
        'environment   dev | production  yes       -\n',
      ].join('\n'),
    ),
    one.stdout,
  );
  assert.match((await cli(t, ['actions', 'get_plan'], { api })).stdout, /\nIt takes no input\.\n$/);
  const unknown = await cli(t, ['actions', 'nope'], { api });
  assert.equal(unknown.code, 1);
  assert.match(unknown.stderr, /code: ACTION_NOT_OFFERED/);
  assert.equal(api.seen.filter((c) => c.method === 'POST').length, 0);
});
