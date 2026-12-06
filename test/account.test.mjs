/**
 * orkosi login | logout | whoami against the fake API: the key is checked with GET /me before it is saved, saved
 * with mode 0600, never printed (not at the prompt, not in the answer, not in an error), and the environment
 * overrides the file.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

// The command line is CommonJS (it must start on a bare Node.js without a build); the suites are node:test modules.
const require = createRequire(import.meta.url);
const { cli, fakeApi, ok, refusal, tempHome, piped, terminal, KEY } = require('./helpers');

const ME = {
  data: {
    key: { id: 'key-1', name: 'laptop', scopes: ['products:read', 'workspace:write'] },
    tenant: { id: 't-1', slug: 'acme', name: 'Acme', plan: 'pro' },
    user_id: 7,
    credits: { credits: 1234, cents: 1234 },
    products: 3,
  },
};
const configFile = (home) => path.join(home, '.config', 'orkosi', 'config.json');
const savedIn = (home) => JSON.parse(fs.readFileSync(configFile(home), 'utf8'));

test('login with the key piped in: checked with GET /me, saved with mode 0600, never printed', async (t) => {
  const home = tempHome(t);
  const api = await fakeApi(t, { 'GET /me': ok(ME) });
  const out = await cli(t, ['login'], { api, home, signedIn: false, stdin: piped(`${KEY}\n`) });

  assert.equal(out.code, 0);
  assert.equal(api.seen.length, 1);
  assert.equal(api.seen[0].method, 'GET');
  assert.equal(api.seen[0].path, '/me');
  assert.equal(api.seen[0].headers.authorization, `Bearer ${KEY}`);

  assert.equal(fs.statSync(configFile(home)).mode & 0o777, 0o600);
  const saved = savedIn(home);
  assert.equal(saved.api_key, KEY);
  assert.equal(saved.api_url, api.url, 'a server other than the default is saved with its key');
  assert.match(saved.saved_at, /^\d{4}-\d{2}-\d{2}T/);

  assert.match(out.stdout, /^Signed in to Acme \(acme\), plan pro with the key "laptop"\.\nSaved in .*config\.json/);
  assert.ok(!out.stdout.includes(KEY) && !out.stderr.includes(KEY), 'the key is never printed');
  assert.equal(out.stderr, '', 'a piped key is not prompted for');
});

test('login at a terminal: the prompt is on stderr, raw mode hides the typing, backspace works', async (t) => {
  const home = tempHome(t);
  const api = await fakeApi(t, { 'GET /me': ok(ME) });
  // typed: the key with one wrong character, a backspace, an arrow key (ignored), then Enter
  const stdin = terminal();
  stdin.write(`${KEY}X\u007f`);
  stdin.write('\u001b[A');
  stdin.write('\r');
  const out = await cli(t, ['login'], { api, home, signedIn: false, stdin });

  assert.equal(out.code, 0);
  assert.deepEqual(stdin.rawModes, [true, false], 'raw mode on for the secret, off again after');
  assert.equal(out.stderr, 'Orkosi API key (not shown): \n');
  assert.ok(!out.stdout.includes(KEY));
  assert.equal(api.seen[0].headers.authorization, `Bearer ${KEY}`);
  assert.equal(savedIn(home).api_key, KEY);
});

test('login --json prints what GET /me answered: the name and scopes of the key, never the key', async (t) => {
  const api = await fakeApi(t, { 'GET /me': ok(ME) });
  const out = await cli(t, ['login', '--json'], { api, signedIn: false, stdin: piped(KEY) });
  assert.equal(out.code, 0);
  assert.deepEqual(JSON.parse(out.stdout), ME);
  assert.equal(out.stderr, '');
});

test('login with a key the server refuses: exit 2, the code and request id of the API, nothing saved', async (t) => {
  const home = tempHome(t);
  const api = await fakeApi(t, { 'GET /me': refusal(401, 'INVALID_API_KEY', 'Invalid or expired API key', 'req-401') });
  const out = await cli(t, ['login'], { api, home, signedIn: false, stdin: piped(`${KEY}\n`) });
  assert.equal(out.code, 2);
  assert.equal(out.stdout, '');
  assert.match(
    out.stderr,
    /error: Invalid or expired API key\n {2}code: INVALID_API_KEY\n {2}status: 401\n {2}request id: req-401/,
  );
  assert.ok(!out.stderr.includes(KEY));
  assert.equal(fs.existsSync(configFile(home)), false);
});

test('login without a key, or with something that cannot be one: exit 1, no request, nothing saved', async (t) => {
  const home = tempHome(t);
  const api = await fakeApi(t, { 'GET /me': ok(ME) });
  const empty = await cli(t, ['login'], { api, home, signedIn: false, stdin: piped('\n') });
  assert.equal(empty.code, 1);
  assert.match(empty.stderr, /No API key given\./);
  const spaced = await cli(t, ['login'], { api, home, signedIn: false, stdin: piped('two words here\n') });
  assert.equal(spaced.code, 1);
  assert.match(spaced.stderr, /That is not an API key/);
  assert.ok(!spaced.stderr.includes('two words here'), 'what was typed is not repeated');
  assert.equal(api.seen.length, 0);
  assert.equal(fs.existsSync(configFile(home)), false);
});

test('Ctrl-C at the key prompt: exit 130, the terminal is put back, nothing saved, no request', async (t) => {
  const home = tempHome(t);
  const api = await fakeApi(t, { 'GET /me': ok(ME) });
  const stdin = terminal('ak_half\u0003');
  const out = await cli(t, ['login'], { api, home, signedIn: false, stdin });
  assert.equal(out.code, 130);
  assert.deepEqual(stdin.rawModes, [true, false]);
  assert.match(out.stderr, /code: CANCELLED/);
  assert.ok(!out.stderr.includes('ak_half'));
  assert.equal(api.seen.length, 0);
  assert.equal(fs.existsSync(configFile(home)), false);
});

test('whoami: the saved key signs the request; ORKOSI_API_KEY overrides it; the answer never has a key', async (t) => {
  const home = tempHome(t);
  const api = await fakeApi(t, { 'GET /me': ok(ME) });
  const fileKey = `ak_${'f'.repeat(48)}`;
  await cli(t, ['login'], { api, home, signedIn: false, stdin: piped(fileKey) });

  const fromFile = await cli(t, ['whoami'], { home, signedIn: false }); // no ORKOSI_API_URL either: the saved server
  assert.equal(fromFile.code, 0);
  assert.equal(api.seen.at(-1).headers.authorization, `Bearer ${fileKey}`);
  assert.match(fromFile.stdout, /Workspace {2}Acme \(acme\), plan pro/);
  assert.match(fromFile.stdout, /Key {8}laptop/);
  assert.match(fromFile.stdout, /Scopes {5}products:read, workspace:write/);
  assert.match(fromFile.stdout, /Credits {4}1234/);
  assert.match(fromFile.stdout, /Key from {3}.*config\.json/);
  assert.ok(fromFile.stdout.includes(`Server     ${api.url}`));

  const fromEnv = await cli(t, ['whoami'], { api, home });
  assert.equal(api.seen.at(-1).headers.authorization, `Bearer ${KEY}`);
  assert.match(fromEnv.stdout, /Key from {3}ORKOSI_API_KEY/);
  for (const out of [fromFile, fromEnv]) assert.ok(!/ak_[a-z]{10}/.test(out.stdout + out.stderr));
});

test('no key anywhere: exit 2 before any request, with the two ways to sign in', async (t) => {
  const api = await fakeApi(t, { 'GET /me': ok(ME) });
  for (const argv of [['whoami'], ['products', 'list'], ['deploy', 'my-app', '--yes'], ['credits', '--json']]) {
    const out = await cli(t, argv, { api, signedIn: false });
    assert.equal(out.code, 2, argv.join(' '));
    assert.equal(out.stdout, '');
    assert.match(out.stderr, /Not signed in/);
    assert.match(out.stderr, /orkosi login.*ORKOSI_API_KEY/);
  }
  assert.equal(api.seen.length, 0);
});

test('logout removes the saved key, says so, and says when the environment still carries one', async (t) => {
  const home = tempHome(t);
  const api = await fakeApi(t, { 'GET /me': ok(ME) });
  await cli(t, ['login'], { api, home, signedIn: false, stdin: piped(KEY) });
  assert.equal(fs.existsSync(configFile(home)), true);

  const out = await cli(t, ['logout'], { home, signedIn: false });
  assert.equal(out.code, 0);
  assert.match(out.stdout, /^Signed out\. Removed .*config\.json\.\n$/);
  assert.equal(out.stderr, '');
  assert.equal(fs.existsSync(configFile(home)), false);
  assert.equal((await cli(t, ['whoami'], { api, home, signedIn: false })).code, 2);

  const again = await cli(t, ['logout'], { home });
  assert.equal(again.code, 0);
  assert.equal(again.stdout, 'No saved key on this computer.\n');
  assert.match(again.stderr, /ORKOSI_API_KEY is still set in this shell/);

  const json = await cli(t, ['logout', '--json'], { home });
  assert.deepEqual(JSON.parse(json.stdout), { data: { signed_out: true, removed: false } });
  assert.equal(json.stderr, '');
});
