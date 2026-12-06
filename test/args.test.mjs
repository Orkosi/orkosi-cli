/**
 * The command line itself: which words name a command, --help for the tool and for every command, --version from
 * the package, and what a wrong command line answers (exit 1, on stderr, without a request leaving).
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

// The command line is CommonJS (it must start on a bare Node.js without a build); the suites are node:test modules.
const require = createRequire(import.meta.url);
const { COMMANDS, FAMILIES, findCommand } = require('../lib/commands');
const { cli, fakeApi, ok, actionsBody } = require('./helpers');

const PRODUCT = { id: '8036a080-05d7-49f4-b932-4a25779d355b', slug: 'my-app', name: 'My App', status: 'active' };

test('--version prints the version of the package and nothing else', async (t) => {
  const out = await cli(t, ['--version']);
  assert.equal(out.code, 0);
  assert.equal(out.stdout, `${require('../package.json').version}\n`);
  assert.equal(out.stderr, '');
  assert.equal((await cli(t, ['-v'])).stdout, out.stdout);
});

test('--help lists every command with its summary, the options, the environment and the exit codes', async (t) => {
  const out = await cli(t, ['--help'], { signedIn: false });
  assert.equal(out.code, 0);
  assert.equal(out.stderr, '');
  for (const command of COMMANDS) {
    assert.ok(out.stdout.includes(`  ${command.name} `), `the help names "${command.name}"`);
    assert.ok(out.stdout.includes(command.summary), `the help says what "${command.name}" does`);
  }
  for (const word of ['--json', '--yes', '--debug', '--timeout', 'ORKOSI_API_KEY', 'ORKOSI_API_URL', 'NO_COLOR', '130'])
    assert.ok(out.stdout.includes(word), `the help names ${word}`);
  assert.equal((await cli(t, [], { signedIn: false })).stdout, out.stdout, 'no words at all is the same help');
  assert.equal((await cli(t, ['-h'], { signedIn: false })).stdout, out.stdout);
});

test('every command has its own --help: usage, an example, and no request leaves', async (t) => {
  const api = await fakeApi(t);
  for (const command of COMMANDS) {
    const out = await cli(t, [...command.name.split(' '), '--help'], { api, signedIn: false });
    assert.equal(out.code, 0, `orkosi ${command.name} --help`);
    assert.equal(out.stderr, '');
    assert.ok(out.stdout.startsWith(`orkosi ${command.name}: ${command.summary}`));
    assert.ok(out.stdout.includes(`Usage: ${command.usage}`));
    assert.ok(command.examples.length >= 1, `"${command.name}" has an example`);
    for (const example of command.examples) {
      assert.ok(out.stdout.includes(example));
      assert.ok(example.includes(`orkosi ${command.name}`), `the example of "${command.name}" is of that command`);
    }
    for (const arg of command.args || [])
      assert.ok(command.usage.includes(`<${arg.name}>`), `usage names <${arg.name}>`);
    for (const option of Object.keys(command.options || {})) assert.ok(out.stdout.includes(`--${option}`));
    assert.equal((await cli(t, ['help', ...command.name.split(' ')], { signedIn: false })).stdout, out.stdout);
  }
  assert.equal(api.seen.length, 0);
});

test('a family word alone is not a command: it says which commands it takes', async (t) => {
  for (const word of FAMILIES) {
    const out = await cli(t, [word]);
    assert.equal(out.code, 1, `orkosi ${word}`);
    assert.equal(out.stdout, '');
    assert.match(out.stderr, new RegExp(`"orkosi ${word}" takes: `));
    const help = await cli(t, [word, '--help']);
    assert.equal(help.code, 0);
    assert.match(help.stdout, new RegExp(`Usage: orkosi ${word} <command>`));
  }
  const wrong = await cli(t, ['logs', 'everything', 'my-app']);
  assert.equal(wrong.code, 1);
  assert.match(wrong.stderr, /Unknown command "logs everything"\. "orkosi logs" takes: build, runtime\./);
});

test('a wrong command line is exit 1 with code USAGE on stderr, and no request leaves', async (t) => {
  const api = await fakeApi(t);
  const cases = [
    [['frobnicate'], /Unknown command "frobnicate"/],
    [['products', 'list', '--colour'], /Unknown option '--colour'/],
    [['products', 'get'], /Missing <product>/],
    [['deploy'], /Missing <product>/],
    [['tasks', 'create', 'my-app'], /Missing <text>/],
    [['products', 'list', '--limit', 'ten'], /--limit must be a whole number/],
    [['products', 'list', '--offset=-1'], /--offset must be a whole number/],
    [['products', 'list', '--offset', '-1'], /Option '--offset' argument is ambiguous\.\n/],
    [['credits', '--timeout', 'soon'], /--timeout must be a number of seconds/],
    [['credits', '--api-url', 'http://example.com'], /must start with https:\/\//],
    [['action', 'deploy_product', '--input', '{not json'], /--input is not valid JSON/],
    [['action', 'deploy_product', '--input', '[1]'], /--input must be a JSON object/],
  ];
  for (const [argv, words] of cases) {
    const out = await cli(t, argv, { api });
    assert.equal(out.code, 1, argv.join(' '));
    assert.equal(out.stdout, '', argv.join(' '));
    assert.match(out.stderr, words);
    assert.match(out.stderr, /code: USAGE/);
  }
  assert.equal(api.seen.length, 0);
});

test('too many arguments are refused without repeating them (a value with spaces may be a secret)', async (t) => {
  const out = await cli(t, ['env', 'set', 'my-app', 'TOKEN', 'first', 'second-half-of-a-secret']);
  assert.equal(out.code, 1);
  assert.match(out.stderr, /Too many arguments: 4 given, "orkosi env set" takes 3\./);
  assert.ok(!out.stderr.includes('second-half-of-a-secret'));
  assert.ok(!out.stderr.includes('first'));
});

test('options may stand before the command, after it or between its arguments', async (t) => {
  const api = await fakeApi(t, {
    'GET /products': ok({ data: [PRODUCT], page: { limit: 5, offset: 0, total: 1 } }),
    'GET /actions': ok(actionsBody()),
    'POST /actions/get_launch_checklist': ok({ data: { action: 'get_launch_checklist', result: { ok: true } } }),
  });
  const orders = [
    ['--json', '--limit', '5', 'products', 'list'],
    ['products', '--limit', '5', 'list', '--json'],
    ['products', 'list', '--limit=5', '--json'],
  ];
  for (const argv of orders) {
    const out = await cli(t, argv, { api });
    assert.equal(out.code, 0, argv.join(' '));
    assert.deepEqual(JSON.parse(out.stdout).data, [PRODUCT]);
  }
  assert.deepEqual(
    api.made('GET', '/products').map((c) => c.query),
    [{ limit: '5' }, { limit: '5' }, { limit: '5' }],
  );
  // the value of --input is never taken for a command word, wherever it stands
  const early = await cli(t, ['--input', '{"product_slug":"my-app"}', 'action', 'get_launch_checklist'], { api });
  assert.equal(early.code, 0);
  assert.deepEqual(api.made('POST', '/actions/get_launch_checklist')[0].body, { input: { product_slug: 'my-app' } });
});

test('the command table is sound: unique names, one or two words, one type per option name, a group each', () => {
  const names = COMMANDS.map((c) => c.name);
  assert.equal(new Set(names).size, names.length);
  const types = new Map();
  for (const command of COMMANDS) {
    assert.match(command.name, /^[a-z]+( [a-z]+)?$/);
    assert.equal(typeof command.run, 'function');
    assert.ok(command.group && command.summary && command.usage);
    assert.deepEqual(findCommand(command.name.split(' ')).command, command);
    const required = (command.args || []).map((a) => Boolean(a.required));
    assert.deepEqual(required, [...required].sort().reverse(), `"${command.name}": required arguments come first`);
    for (const [option, spec] of Object.entries(command.options || {})) {
      if (types.has(option)) assert.equal(spec.type, types.get(option), `--${option} has one type everywhere`);
      types.set(option, spec.type);
    }
  }
  // a one-word command and a family never share their first word ("env" is a family, so "env" alone is not a command)
  for (const name of names.filter((n) => !n.includes(' '))) assert.ok(!FAMILIES.has(name), name);
});
