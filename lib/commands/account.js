'use strict';

/**
 * lib/commands/account.js: orkosi login, logout, whoami.
 *
 * The key is checked against GET /me before it is saved, and it is never printed: not at the prompt, not in the
 * answer, not with --json (GET /me answers the key's id, name and scopes, never the key).
 */

const { usage } = require('../errors');
const { writeConfig, clearConfig, looksLikeKey, DEFAULT_API_URL, KEY_ENV } = require('../config');
const { readSecret } = require('../prompt');
const { keyValues, clean } = require('../output');

const WHERE_KEYS_ARE = 'Create a key under Integrations, API in the Orkosi app.';

/** "Acme (acme), plan pro" from GET /me. @param {any} me */
function workspaceOf(me) {
  const t = me && me.tenant;
  if (!t) return null;
  return `${t.name || t.slug || t.id}${t.slug && t.name ? ` (${t.slug})` : ''}, plan ${t.plan || 'free'}`;
}

const login = {
  name: 'login',
  group: 'Account',
  auth: false,
  summary: 'Sign in with an API key and save it on this computer',
  usage: 'orkosi login [--api-url <url>]',
  description: [
    'Asks for an API key without showing it, checks it with the server and saves it in',
    '~/.config/orkosi/config.json, which only you can read. When the key is piped in, the first line is the key.',
    WHERE_KEYS_ARE,
  ].join('\n'),
  examples: ['orkosi login', 'printf \'%s\' "$ORKOSI_KEY" | orkosi login'],
  async run(ctx) {
    const key = (await readSecret(ctx.io, 'Orkosi API key (not shown): ')).trim();
    if (!key) throw usage('No API key given.', WHERE_KEYS_ARE);
    if (!looksLikeKey(key)) throw usage('That is not an API key: a key has no spaces and is one line.', WHERE_KEYS_ARE);
    ctx.secrets.push(key);
    const res = await ctx.clientFor(key).request({ path: '/me' });
    const saved = { api_key: key, saved_at: new Date().toISOString() };
    if (ctx.settings.apiUrl !== DEFAULT_API_URL) saved.api_url = ctx.settings.apiUrl;
    const file = writeConfig(ctx.env, saved);
    ctx.out.emit(res.body, () => {
      const me = (res.body && res.body.data) || {};
      const keyName = me.key && me.key.name ? ` with the key "${clean(me.key.name)}"` : '';
      ctx.out.line(`Signed in to ${clean(workspaceOf(me) || ctx.settings.apiUrl)}${keyName}.`);
      ctx.out.line(`Saved in ${file} (only you can read it).`);
    });
    if (String(ctx.env[KEY_ENV] || '').trim())
      ctx.out.note(`Note: ${KEY_ENV} is set in this shell and is used before the saved key.`);
  },
};

const logout = {
  name: 'logout',
  group: 'Account',
  auth: false,
  summary: 'Remove the saved API key from this computer',
  usage: 'orkosi logout',
  examples: ['orkosi logout'],
  async run(ctx) {
    const { file, removed } = clearConfig(ctx.env);
    ctx.out.emit({ data: { signed_out: true, removed } }, () => {
      ctx.out.line(removed ? `Signed out. Removed ${file}.` : 'No saved key on this computer.');
    });
    if (String(ctx.env[KEY_ENV] || '').trim())
      ctx.out.note(`Note: ${KEY_ENV} is still set in this shell; unset it to stop using that key.`);
  },
};

const whoami = {
  name: 'whoami',
  group: 'Account',
  summary: 'Show the workspace and the key this computer is signed in with',
  usage: 'orkosi whoami',
  examples: ['orkosi whoami', 'orkosi whoami --json'],
  async run(ctx) {
    const res = await ctx.client.request({ path: '/me' });
    ctx.out.emit(res.body, () => {
      const me = (res.body && res.body.data) || {};
      const key = me.key || {};
      ctx.out.line(
        keyValues([
          ['Workspace', workspaceOf(me)],
          ['Key', key.name || key.id],
          ['Scopes', Array.isArray(key.scopes) ? key.scopes.join(', ') : null],
          ['Credits', me.credits ? me.credits.credits : null],
          ['Products', me.products],
          ['Server', ctx.settings.apiUrl],
          ['Key from', ctx.settings.apiKeySource === 'env' ? KEY_ENV : ctx.settings.configFile],
        ]),
      );
    });
  },
};

module.exports = [login, logout, whoami];
