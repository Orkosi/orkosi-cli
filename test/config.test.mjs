/**
 * Where the key lives: the config file and its permissions (in a temporary HOME), and what overrides what
 * (--api-url, then ORKOSI_API_URL, then the saved address, then https://orkosi.com; ORKOSI_API_KEY before the file).
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

// The command line is CommonJS (it must start on a bare Node.js without a build); the suites are node:test modules.
const require = createRequire(import.meta.url);
const config = require('../lib/config');
const { tempHome, cli, fakeApi, ok, piped, KEY } = require('./helpers');

const modeOf = (file) => fs.statSync(file).mode & 0o777;
const ME = { data: { key: { id: 'k1', name: 'ci', scopes: ['products:read'] }, tenant: null, products: 0 } };

test('writeConfig: ~/.config/orkosi/config.json, mode 0600, in a directory of mode 0700', (t) => {
  const env = { HOME: tempHome(t) };
  const file = config.writeConfig(env, { api_key: KEY });
  assert.equal(file, path.join(env.HOME, '.config', 'orkosi', 'config.json'));
  assert.equal(modeOf(file), 0o600);
  assert.equal(modeOf(path.dirname(file)), 0o700);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { api_key: KEY });
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['config.json'], 'no temporary file is left behind');
});

test('writeConfig tightens a file that was readable by others, whatever the umask', (t) => {
  const env = { HOME: tempHome(t) };
  const file = config.configPath(env);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '{"api_key":"old"}', { mode: 0o644 });
  fs.chmodSync(file, 0o644);
  assert.equal(config.readConfig(env).readableByOthers, true);
  const before = process.umask(0o000);
  t.after(() => process.umask(before));
  config.writeConfig(env, { api_key: KEY });
  assert.equal(modeOf(file), 0o600);
  assert.equal(config.readConfig(env).readableByOthers, false);
  assert.equal(config.readConfig(env).config.api_key, KEY);
});

test('XDG_CONFIG_HOME moves the file; clearConfig removes it and says whether there was one', (t) => {
  const home = tempHome(t);
  const env = { HOME: home, XDG_CONFIG_HOME: path.join(home, 'elsewhere') };
  const file = config.writeConfig(env, { api_key: KEY });
  assert.equal(file, path.join(home, 'elsewhere', 'orkosi', 'config.json'));
  assert.deepEqual(config.clearConfig(env), { file, removed: true });
  assert.equal(fs.existsSync(file), false);
  assert.deepEqual(config.clearConfig(env), { file, removed: false });
});

test('resolveSettings: nothing saved and nothing set is no key and https://orkosi.com', (t) => {
  const settings = config.resolveSettings({ HOME: tempHome(t) });
  assert.equal(settings.apiKey, null);
  assert.equal(settings.apiKeySource, null);
  assert.equal(settings.apiUrl, 'https://orkosi.com');
  assert.equal(settings.apiUrlSource, 'default');
});

test('resolveSettings: the environment overrides the file, and --api-url overrides both', (t) => {
  const home = tempHome(t);
  config.writeConfig({ HOME: home }, { api_key: 'ak_saved_key_in_file', api_url: 'https://saved.example.com/' });

  const fromFile = config.resolveSettings({ HOME: home });
  assert.deepEqual(
    [fromFile.apiKey, fromFile.apiKeySource, fromFile.apiUrl, fromFile.apiUrlSource],
    ['ak_saved_key_in_file', 'config', 'https://saved.example.com', 'config'],
  );

  const fromEnv = config.resolveSettings({
    HOME: home,
    ORKOSI_API_KEY: KEY,
    ORKOSI_API_URL: 'https://ci.example.com///',
  });
  assert.deepEqual(
    [fromEnv.apiKey, fromEnv.apiKeySource, fromEnv.apiUrl, fromEnv.apiUrlSource],
    [KEY, 'env', 'https://ci.example.com', 'env'],
  );

  const blank = config.resolveSettings({ HOME: home, ORKOSI_API_KEY: '  ', ORKOSI_API_URL: '' });
  assert.equal(blank.apiKeySource, 'config', 'an empty variable is an unset variable');
  assert.equal(blank.apiUrlSource, 'config');

  const fromFlag = config.resolveSettings(
    { HOME: home, ORKOSI_API_URL: 'https://ci.example.com' },
    { 'api-url': 'http://localhost:3001' },
  );
  assert.deepEqual([fromFlag.apiUrl, fromFlag.apiUrlSource], ['http://localhost:3001', 'flag']);
});

test('normalizeApiUrl: https anywhere, plain http for this computer only, never a password in it', () => {
  assert.equal(config.normalizeApiUrl('https://orkosi.com/', 'x'), 'https://orkosi.com');
  assert.equal(config.normalizeApiUrl('http://127.0.0.1:3001', 'x'), 'http://127.0.0.1:3001');
  assert.equal(config.normalizeApiUrl('http://[::1]:3001/', 'x'), 'http://[::1]:3001');
  assert.equal(config.normalizeApiUrl('https://host.example.com/base/', 'x'), 'https://host.example.com/base');
  assert.throws(
    () => config.normalizeApiUrl('http://orkosi.com', 'ORKOSI_API_URL'),
    /ORKOSI_API_URL must start with https/,
  );
  assert.throws(() => config.normalizeApiUrl('https://user:secret@orkosi.com', 'x'), /must not carry a user name/);
  assert.throws(() => config.normalizeApiUrl('orkosi.com', 'x'), /is not a web address/);
  assert.throws(() => config.normalizeApiUrl('ftp://orkosi.com', 'x'), /must start with https/);
});

test('a config file that is not JSON stops a command with the way to repair it, and does not stop login', async (t) => {
  const home = tempHome(t);
  const file = config.configPath({ HOME: home });
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '{ half a file');
  const api = await fakeApi(t, { 'GET /me': ok(ME) });

  const broken = await cli(t, ['whoami'], { api, home, signedIn: false });
  assert.equal(broken.code, 1);
  assert.match(broken.stderr, /is not valid JSON\.\n {2}code: CONFIG_INVALID\n {2}hint: Run "orkosi login"/);
  assert.equal(api.seen.length, 0);

  const repaired = await cli(t, ['login'], { api, home, signedIn: false, stdin: piped(`${KEY}\n`) });
  assert.equal(repaired.code, 0);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).api_key, KEY);
});

test('a saved key other users can read is used, with a warning on stderr that names the fix', async (t) => {
  const home = tempHome(t);
  const file = config.writeConfig({ HOME: home }, { api_key: KEY });
  fs.chmodSync(file, 0o644);
  const api = await fakeApi(t, { 'GET /me': ok(ME) });

  const human = await cli(t, ['whoami'], { api, home, signedIn: false });
  assert.equal(human.code, 0);
  assert.match(human.stderr, /Warning: other users of this computer can read .*config\.json\. Run: chmod 600 /);

  const json = await cli(t, ['whoami', '--json'], { api, home, signedIn: false });
  assert.deepEqual(JSON.parse(json.stdout), ME);
  assert.equal(json.stderr, '', '--json prints the answer and nothing else');
});
