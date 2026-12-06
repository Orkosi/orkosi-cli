/**
 * The executable itself (bin/orkosi.js), started as a separate process the way a shell or a CI step starts it:
 * the exit code really is the process's, the streams really are stdout and stderr, and the key comes from the real
 * environment. The other suites call run() in this process; this one proves the last few lines around it.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

// The command line is CommonJS (it must start on a bare Node.js without a build); the suites are node:test modules.
const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const { fakeApi, tempHome, ok, refusal, actionsBody, proposal, KEY } = require('./helpers');

const BIN = path.join(HERE, '..', 'bin', 'orkosi.js');
const PACKAGE = require('../package.json');

/**
 * Start the command and wait for it to end.
 * @param {import('node:test').TestContext} t
 * @param {string[]} argv
 * @param {{ env?: Record<string, string>, input?: string, home?: string }} [o]
 * @returns {Promise<{ code: number|null, stdout: string, stderr: string, home: string }>}
 */
function orkosi(t, argv, { env = {}, input = '', home = null } = {}) {
  const dir = home || tempHome(t);
  return new Promise((resolve, reject) => {
    // Only what is listed here reaches the child: a key or an address in the developer's own shell must not.
    const child = spawn(process.execPath, [BIN, ...argv], { env: { PATH: process.env.PATH, HOME: dir, ...env } });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr, home: dir }));
    child.stdin.end(input);
  });
}

test('the package offers the command: a bin entry that points at a file a shell can start', () => {
  assert.deepEqual(PACKAGE.bin, { orkosi: 'bin/orkosi.js' });
  assert.ok(PACKAGE.files.includes('bin') && PACKAGE.files.includes('lib'), 'a published package would carry it');
  assert.ok(fs.readFileSync(BIN, 'utf8').startsWith('#!/usr/bin/env node\n'));
  if (process.platform !== 'win32') assert.ok(fs.statSync(BIN).mode & 0o111, 'the file is executable');
  assert.deepEqual(PACKAGE.dependencies || {}, {}, 'the command line runs on Node.js alone');
});

test('--version and --help: exit 0, on stdout, without a key and without a request', async (t) => {
  const version = await orkosi(t, ['--version']);
  assert.deepEqual([version.code, version.stdout, version.stderr], [0, `${PACKAGE.version}\n`, '']);
  const help = await orkosi(t, ['--help']);
  assert.equal(help.code, 0);
  assert.equal(help.stderr, '');
  assert.match(help.stdout, /^orkosi \d+\.\d+\.\d+/);
  for (const word of ['login', 'products list', 'deploy', 'logs build', 'env set', 'domains add', 'actions'])
    assert.ok(help.stdout.includes(word), word);
  const bare = await orkosi(t, []);
  assert.equal(bare.stdout, help.stdout, 'no words at all is the same overview');
});

test('exit codes of the real process: 0 done, 1 refused or wrong, 2 not signed in', async (t) => {
  const api = await fakeApi(t, {
    'GET /credits': ok({ data: { balance: 12, reserved: 2, available: 10 } }),
    'GET /products/nope': refusal(404, 'NOT_FOUND', 'Product not found', 'req-404'),
    'GET /products': ok({ data: [], page: { limit: 100, offset: 0, total: 0 } }),
  });
  const env = { ORKOSI_API_KEY: KEY, ORKOSI_API_URL: api.url };

  const done = await orkosi(t, ['credits', '--json'], { env });
  assert.equal(done.code, 0);
  assert.deepEqual(JSON.parse(done.stdout), { data: { balance: 12, reserved: 2, available: 10 } });
  assert.equal(done.stderr, '');
  assert.equal(api.seen[0].headers.authorization, `Bearer ${KEY}`, 'ORKOSI_API_KEY of the real environment is the key');

  const wrong = await orkosi(t, ['products', 'explode'], { env });
  assert.equal(wrong.code, 1);
  assert.equal(wrong.stdout, '');
  assert.match(wrong.stderr, /^error: Unknown command "products explode"\./);

  const unsigned = await orkosi(t, ['credits'], { env: { ORKOSI_API_URL: api.url } });
  assert.equal(unsigned.code, 2);
  assert.equal(unsigned.stdout, '');
  assert.match(unsigned.stderr, /code: NOT_SIGNED_IN/);
  assert.equal(api.made('GET', '/credits').length, 1, 'without a key no request leaves');
});

test('login with the key piped in, then a command that reads it from the file, then logout', async (t) => {
  const api = await fakeApi(t, {
    'GET /me': ok({
      data: { key: { id: 'k1', name: 'laptop', scopes: ['products:read'] }, tenant: { name: 'Acme' }, products: 2 },
    }),
    'GET /credits': ok({ data: { balance: 1, reserved: 0, available: 1 } }),
  });
  const env = { ORKOSI_API_URL: api.url };
  const login = await orkosi(t, ['login'], { env, input: `${KEY}\n` });
  assert.equal(login.code, 0, login.stderr);
  assert.ok(!login.stdout.includes(KEY) && !login.stderr.includes(KEY), 'the key is never printed');

  const file = path.join(login.home, '.config', 'orkosi', 'config.json');
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).api_key, KEY);
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);

  const credits = await orkosi(t, ['credits', '--json'], { home: login.home });
  assert.equal(credits.code, 0, credits.stderr);
  assert.equal(
    api.made('GET', '/credits')[0].headers.authorization,
    `Bearer ${KEY}`,
    'the saved key and the saved address',
  );

  const logout = await orkosi(t, ['logout'], { home: login.home });
  assert.equal(logout.code, 0);
  assert.equal(fs.existsSync(file), false);
  assert.equal((await orkosi(t, ['credits'], { home: login.home })).code, 2);
});

test('in a pipeline a change needs --yes: without it nothing is confirmed, with it the change is made', async (t) => {
  const api = await fakeApi(t, {
    'GET /actions': ok(actionsBody()),
    'POST /actions/deploy_product': proposal('deploy_product', 'c-1'),
    'POST /confirmations/c-1': (call) =>
      ok({
        data: {
          decision: call.body.decision,
          confirmation: { id: 'c-1', title: 'Deploy My App to dev', status: 'confirmed' },
          result: call.body.decision === 'confirm' ? { deployment_id: 412, status: 'queued' } : null,
        },
      }),
  });
  const env = { ORKOSI_API_KEY: KEY, ORKOSI_API_URL: api.url };
  const asked = await orkosi(t, ['deploy', 'my-app'], { env });
  assert.notEqual(asked.code, 0);
  assert.match(asked.stderr, /--yes/);
  assert.ok(
    api.made('POST', '/confirmations/c-1').every((call) => call.body.decision === 'cancel'),
    'nothing was confirmed on behalf of a person who was not asked',
  );
  const before = api.made('POST', '/confirmations/c-1').length;

  const yes = await orkosi(t, ['deploy', 'my-app', '--yes'], { env });
  assert.equal(yes.code, 0, yes.stderr);
  assert.equal(yes.stdout, 'Confirmed: Deploy My App to dev\ndeployment_id: 412\nstatus: queued\n');
  const sent = api.made('POST', '/confirmations/c-1').slice(before);
  assert.deepEqual(
    sent.map((call) => call.body),
    [{ decision: 'confirm' }],
  );
});
