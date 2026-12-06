'use strict';

/**
 * lib/config.js: where the orkosi command keeps its API key, and which Orkosi server it talks to.
 *
 * The key is read from the environment first (ORKOSI_API_KEY, for CI), then from the file "orkosi login" writes:
 * ~/.config/orkosi/config.json (or $XDG_CONFIG_HOME/orkosi/config.json), mode 0600 in a directory of mode 0700.
 * The server is --api-url, then ORKOSI_API_URL, then the address saved at login, then https://orkosi.com: the same
 * variable names and the same default as the Orkosi stdio MCP server.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { CliError, usage } = require('./errors');

const DEFAULT_API_URL = 'https://orkosi.com';
/** Every route of the public API lives under this prefix. */
const API_PREFIX = '/api/v1/public';
const KEY_ENV = 'ORKOSI_API_KEY';
const URL_ENV = 'ORKOSI_API_URL';
const FILE_MODE = 0o600;
const DIR_MODE = 0o700;
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

/** @param {Record<string, string|undefined>} env */
function configDir(env) {
  const base = env.XDG_CONFIG_HOME || path.join(env.HOME || env.USERPROFILE || os.homedir(), '.config');
  return path.join(base, 'orkosi');
}

/** @param {Record<string, string|undefined>} env */
const configPath = (env) => path.join(configDir(env), 'config.json');

/**
 * The saved settings, {} when nobody signed in on this computer.
 * @param {Record<string, string|undefined>} env
 * @returns {{ config: Record<string, any>, file: string, exists: boolean, readableByOthers: boolean }}
 */
function readConfig(env) {
  const file = configPath(env);
  let raw;
  let mode;
  try {
    raw = fs.readFileSync(file, 'utf8');
    mode = fs.statSync(file).mode;
  } catch (err) {
    if (err && err.code === 'ENOENT') return { config: {}, file, exists: false, readableByOthers: false };
    throw new CliError(`Cannot read ${file}: ${err.code || err.message}`, { code: 'CONFIG_UNREADABLE' });
  }
  let config;
  try {
    config = JSON.parse(raw);
  } catch {
    throw new CliError(`${file} is not valid JSON.`, {
      code: 'CONFIG_INVALID',
      hint: 'Run "orkosi login" to write it again.',
    });
  }
  if (!config || typeof config !== 'object' || Array.isArray(config)) config = {};
  // Windows has no group or world bits to judge; everywhere else a key others can read is worth a warning.
  const readableByOthers = process.platform !== 'win32' && (mode & 0o077) !== 0;
  return { config, file, exists: true, readableByOthers };
}

/**
 * Write the settings so that only this user can read them: a temporary file of mode 0600 in the same directory,
 * then a rename over the old file (never a moment with half a file or looser permissions).
 * @param {Record<string, string|undefined>} env
 * @param {Record<string, any>} config
 * @returns {string} the file written
 */
function writeConfig(env, config) {
  const dir = configDir(env);
  const file = configPath(env);
  fs.mkdirSync(dir, { recursive: true, mode: DIR_MODE });
  const tmp = path.join(dir, `.config.json.${process.pid}.tmp`);
  try {
    fs.writeFileSync(tmp, `${JSON.stringify(config, null, 2)}\n`, { mode: FILE_MODE });
    fs.chmodSync(tmp, FILE_MODE); // the mode option is cut by the umask and ignored for a file that already exists
    fs.renameSync(tmp, file);
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    throw new CliError(`Cannot write ${file}: ${err.code || err.message}`, { code: 'CONFIG_UNWRITABLE' });
  }
  return file;
}

/**
 * Remove the saved settings. @param {Record<string, string|undefined>} env
 * @returns {{ file: string, removed: boolean }}
 */
function clearConfig(env) {
  const file = configPath(env);
  const removed = fs.existsSync(file);
  fs.rmSync(file, { force: true });
  return { file, removed };
}

/**
 * The origin of an Orkosi server, checked: https (plain http only for this computer, so a key never crosses a
 * network in clear), no user name or password in it, no trailing slash.
 * @param {string} raw
 * @param {string} from where the value came from, for the message
 */
function normalizeApiUrl(raw, from) {
  const text = String(raw || '').trim();
  let url;
  try {
    url = new URL(text);
  } catch {
    throw usage(`${from} is not a web address: it must look like https://orkosi.com`);
  }
  if (url.username || url.password) throw usage(`${from} must not carry a user name or a password.`);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOOPBACK.has(url.hostname)))
    throw usage(`${from} must start with https:// (plain http is accepted for localhost only).`);
  return `${url.origin}${url.pathname}`.replace(/\/+$/, '');
}

/** An API key travels in a header: printable characters only, no spaces. @param {string} key */
const looksLikeKey = (key) => /^[\x21-\x7e]{8,512}$/.test(key);

/**
 * The key and the server of this run, and where each came from.
 * @param {Record<string, string|undefined>} env
 * @param {{ 'api-url'?: string }} [flags]
 * @param {{ tolerant?: boolean }} [opts] tolerant: a config file that cannot be parsed counts as absent ("orkosi
 *   login" and "orkosi logout" are how a person repairs it, so they must not stop on it)
 */
function resolveSettings(env, flags = {}, { tolerant = false } = {}) {
  let saved;
  try {
    saved = readConfig(env);
  } catch (err) {
    if (!tolerant || err.code !== 'CONFIG_INVALID') throw err;
    saved = { config: {}, file: configPath(env), exists: true, readableByOthers: false };
  }
  const envKey = String(env[KEY_ENV] || '').trim();
  const fileKey = typeof saved.config.api_key === 'string' ? saved.config.api_key.trim() : '';
  const envUrl = String(env[URL_ENV] || '').trim();
  const fileUrl = typeof saved.config.api_url === 'string' ? saved.config.api_url.trim() : '';

  let apiUrl = DEFAULT_API_URL;
  let apiUrlSource = 'default';
  if (flags['api-url']) [apiUrl, apiUrlSource] = [normalizeApiUrl(flags['api-url'], '--api-url'), 'flag'];
  else if (envUrl) [apiUrl, apiUrlSource] = [normalizeApiUrl(envUrl, URL_ENV), 'env'];
  else if (fileUrl) [apiUrl, apiUrlSource] = [normalizeApiUrl(fileUrl, `api_url in ${saved.file}`), 'config'];

  return {
    apiKey: envKey || fileKey || null,
    apiKeySource: envKey ? 'env' : fileKey ? 'config' : null,
    apiUrl,
    apiUrlSource,
    configFile: saved.file,
    configReadableByOthers: Boolean(fileKey) && saved.readableByOthers,
  };
}

module.exports = {
  DEFAULT_API_URL,
  API_PREFIX,
  KEY_ENV,
  URL_ENV,
  FILE_MODE,
  configDir,
  configPath,
  readConfig,
  writeConfig,
  clearConfig,
  normalizeApiUrl,
  looksLikeKey,
  resolveSettings,
};
