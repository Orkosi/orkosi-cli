'use strict';

/**
 * lib/actions.js: the bridged actions of the public API, as the orkosi command runs them.
 *
 *   GET  /actions            what this server offers: name, access (read | write | confirm), the scope it needs,
 *                            whether this key may run it, and the JSON Schema of its input
 *   POST /actions/<name>     { input } runs one. A change answers 202 needs_confirmation: nothing has happened yet
 *   POST /confirmations/<id> { decision: confirm | cancel } is the person's answer to that proposal
 *
 * Nothing here knows the list of actions. Every command that runs one first reads GET /actions, so a command
 * whose action this server does not offer stops with words a person can act on instead of a 404, and an action
 * the server gains is usable the day it lands ("orkosi action <name>").
 *
 * A named command gives its arguments a role (the product, the environment, a domain); the role is matched to
 * the field the action's own input schema declares (product_slug here, product there), so a command does not
 * break on the spelling of a field.
 */

const { CliError, usage, cancelled } = require('./errors');
const { askYesNo } = require('./prompt');
const { clean } = require('./output');

/** The fields a role may be called in an action's input schema, most usual first. */
const ROLES = Object.freeze({
  product: ['product_slug', 'product', 'product_id', 'slug', 'app'],
  environment: ['environment', 'env'],
  deployment: ['deployment_id', 'deployment', 'id', 'version'],
  name: ['name', 'key', 'variable'],
  value: ['value'],
  domain: ['domain', 'hostname', 'host', 'name'],
  lines: ['lines', 'tail'],
  range: ['range', 'period', 'window'],
});

const cache = new WeakMap();

/**
 * The actions this server offers this key, by name. Read once per run.
 * @param {{ request: Function }} client
 * @returns {Promise<Map<string, any>>}
 */
async function discover(client) {
  if (cache.has(client)) return cache.get(client);
  let res;
  try {
    res = await client.request({ path: '/actions' });
  } catch (err) {
    if (err instanceof CliError && err.status === 404)
      throw new CliError('This Orkosi server does not offer actions (GET /actions answered 404).', {
        code: 'ACTIONS_NOT_AVAILABLE',
        status: 404,
        requestId: err.requestId,
        hint: 'Check ORKOSI_API_URL; the products, tasks and credits commands do not need actions.',
      });
    throw err;
  }
  const rows = res.body && res.body.data && Array.isArray(res.body.data.actions) ? res.body.data.actions : [];
  const found = { byName: new Map(rows.filter((r) => r && r.name).map((r) => [String(r.name), r])), body: res.body };
  cache.set(client, found);
  return found;
}

/**
 * The action a command needs, or the reason it cannot run here.
 * @param {{ request: Function }} client
 * @param {string} name
 * @param {string|null} [command] the orkosi command that asked, for the message
 */
async function requireAction(client, name, command = null) {
  const { byName } = await discover(client);
  const row = byName.get(name);
  if (!row)
    throw new CliError(
      `This Orkosi server does not offer the action "${name}"${command ? `, which "orkosi ${command}" needs` : ''}.`,
      { code: 'ACTION_NOT_OFFERED', hint: 'Run "orkosi actions" to see what it offers.' },
    );
  if (row.allowed === false)
    throw new CliError(`This API key may not run "${name}": it needs the scope ${row.scope || 'of that action'}.`, {
      code: 'INSUFFICIENT_SCOPE',
      hint: 'Create a key with that scope under Integrations, API in the Orkosi app, then run "orkosi login".',
    });
  return row;
}

/** --input as an object. @param {string|undefined} raw */
function parseInput(raw) {
  if (raw === undefined || raw === '') return {};
  let value;
  try {
    value = JSON.parse(raw);
  } catch (err) {
    throw usage(`--input is not valid JSON: ${err.message}`, `Example: --input '{"product":"my-app"}'`);
  }
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw usage('--input must be a JSON object.', `Example: --input '{"product":"my-app"}'`);
  return value;
}

const schemaOf = (row) => (row && row.input_schema && typeof row.input_schema === 'object' ? row.input_schema : {});
const propsOf = (schema) => (schema.properties && typeof schema.properties === 'object' ? schema.properties : null);

/**
 * The field of this action that carries a role, or null when its schema is closed and has none.
 * @param {any} schema @param {string} role
 */
function fieldFor(schema, role) {
  const candidates = ROLES[role] || [role];
  const props = propsOf(schema);
  if (!props) return candidates[0];
  const hit = candidates.find((key) => Object.prototype.hasOwnProperty.call(props, key));
  if (hit) return hit;
  return schema.additionalProperties === false ? null : candidates[0];
}

/** A command-line word as the type the schema asks for. @param {any} prop @param {unknown} raw @param {string} key */
function coerce(prop, raw, key) {
  if (typeof raw !== 'string' || !prop) return raw;
  const type = Array.isArray(prop.type) ? prop.type.find((t) => t !== 'null') : prop.type;
  if (type === 'integer' || type === 'number') {
    const n = Number(raw);
    if (raw.trim() === '' || !Number.isFinite(n) || (type === 'integer' && !Number.isInteger(n)))
      throw usage(`${key} must be a${type === 'integer' ? ' whole' : ''} number, got "${raw}".`);
    return n;
  }
  if (type === 'boolean') {
    if (raw === 'true' || raw === 'false') return raw === 'true';
    throw usage(`${key} must be true or false, got "${raw}".`);
  }
  return raw;
}

/**
 * The input of an action from what a named command was given.
 * @param {any} row the action as GET /actions lists it
 * @param {Record<string, unknown>} values role → what the person wrote
 * @param {Record<string, any>} [extra] --input, for the fields no argument covers
 * @param {Record<string, unknown>} [defaults] role → the value used when the action has that field and nobody set it
 * @param {Record<string, string>} [ways] role → the flag of the command that carries it ("--env"), to say how to
 *   give a field the action requires
 */
function buildInput(row, values, extra = {}, defaults = {}, ways = {}) {
  const schema = schemaOf(row);
  const props = propsOf(schema) || {};
  const fields = Object.keys(props);
  const input = { ...extra };
  for (const [role, raw] of Object.entries(values)) {
    if (raw === undefined) continue;
    const key = fieldFor(schema, role);
    if (!key)
      throw usage(
        `The action "${row.name}" takes no ${role} on this server (its input: ${fields.join(', ') || 'nothing'}).`,
        `Run it with: orkosi action ${row.name} --input '<json>'`,
      );
    input[key] = coerce(props[key], raw, key);
  }
  for (const [role, value] of Object.entries(defaults)) {
    const key = (ROLES[role] || [role]).find((k) => Object.prototype.hasOwnProperty.call(props, k));
    if (key && input[key] === undefined) input[key] = value;
  }
  const missing = (Array.isArray(schema.required) ? schema.required : []).filter((key) => input[key] === undefined);
  if (missing.length) {
    const how = missing.map((key) => {
      const role = Object.keys(ways).find((r) => (ROLES[r] || [r]).includes(key));
      if (!role) return `--input '{"${key}": ...}'`;
      const choices = props[key] && Array.isArray(props[key].enum) ? props[key].enum : null;
      return choices ? choices.map((c) => `${ways[role]} ${c}`).join(' or ') : `${ways[role]} <${key}>`;
    });
    throw usage(`The action "${row.name}" also needs: ${missing.join(', ')}.`, `Pass ${how.join(', and ')}`);
  }
  return input;
}

/** What a proposed change says will happen, as lines for stderr. @param {any} proposal */
function proposalLines(proposal) {
  const c = (proposal && proposal.confirmation) || {};
  const lines = [clean(c.title || 'This changes something.')];
  if (c.summary) lines.push(clean(c.summary));
  for (const fact of Array.isArray(c.facts) ? c.facts : []) {
    if (fact && fact.label) lines.push(`  ${clean(fact.label)}: ${clean(fact.value)}`);
  }
  if (c.expires_at) lines.push(`  Waits for an answer until: ${clean(c.expires_at)}`);
  return lines;
}

/**
 * Run one action. A read or a write answers its result. A change answers a proposal: the person is shown what
 * will happen and asked (--yes answers for them), and only a yes sends the confirmation; a no cancels the proposal
 * on the server and ends the run with exit code 130.
 *
 * @param {{ client: any, io: any, flags: Record<string, any>, out: any }} ctx
 * @param {string} name
 * @param {Record<string, any>} input
 * @returns {Promise<any>} the API's answer: of the action, or of the confirmation when one was needed
 */
async function runAction(ctx, name, input) {
  const { client, io, flags, out } = ctx;
  const res = await client.request({ method: 'POST', path: `/actions/${encodeURIComponent(name)}`, body: { input } });
  const result = res.body && res.body.data ? res.body.data.result : null;
  if (!(res.status === 202 || (result && result.needs_confirmation === true))) return res.body;

  const id = result && (result.confirmation_id || (result.confirmation && result.confirmation.id));
  if (!id)
    throw new CliError(`"${name}" asked for a confirmation without saying which one.`, {
      code: 'CONFIRMATION_MISSING',
      requestId: res.requestId,
    });
  const path = `/confirmations/${encodeURIComponent(id)}`;
  const withdraw = () => client.request({ method: 'POST', path, body: { decision: 'cancel' } }).catch(() => null);

  if (!(out.json && flags.yes)) io.stderr.write(`${proposalLines(result).join('\n')}\n`);
  if (!flags.yes) {
    if (!io.stdin.isTTY) {
      await withdraw();
      throw usage('This changes something and nobody is here to confirm it. Nothing changed.', 'Pass --yes.');
    }
    // Ctrl-C at the question is a no as well: askYesNo ends with the "cancelled" error itself.
    const yes = await askYesNo(io, 'Go ahead?').catch(async (err) => {
      await withdraw();
      throw err;
    });
    if (!yes) {
      await withdraw();
      throw cancelled();
    }
  }
  const confirmed = await client.request({ method: 'POST', path, body: { decision: 'confirm' } });
  return confirmed.body;
}

/** Print the answer of runAction. @param {{ out: any }} ctx @param {any} body */
function showActionResult(ctx, body) {
  const { out } = ctx;
  out.emit(body, () => {
    const data = (body && body.data) || {};
    if (data.decision) {
      out.line(`Confirmed: ${clean((data.confirmation && data.confirmation.title) || 'the change')}`);
      if (data.result !== null && data.result !== undefined) out.line(out.render(data.result));
      return;
    }
    if (data.result === null || data.result === undefined) out.line(clean(data.summary || 'Done.'));
    else out.line(out.render(data.result));
  });
}

module.exports = { ROLES, discover, requireAction, parseInput, fieldFor, buildInput, runAction, showActionResult };
