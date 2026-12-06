'use strict';

/**
 * lib/commands/generic.js: orkosi actions | action <name>. The way to every bridged action of the public API,
 * including one this version of the command has no name for.
 *
 *   actions            GET /actions: what this server offers and whether this key may run each
 *   actions <name>     the description and the input of one
 *   action <name>      POST /actions/<name> { input }, with the same confirmation step as the named commands
 */

const { CliError } = require('../errors');
const { discover, requireAction, parseInput, runAction, showActionResult } = require('../actions');
const { clean } = require('../output');

const ACTION_COLUMNS = [
  { title: 'NAME', key: 'name' },
  { title: 'KIND', key: 'access' },
  { title: 'ALLOWED', get: (a) => (a.allowed === false ? 'no' : 'yes') },
  { title: 'WHAT IT DOES', key: 'title', max: 60 },
];

/** The input fields of an action as rows. @param {any} schema */
function fieldRows(schema) {
  const props = (schema && schema.properties) || {};
  const required = new Set((schema && Array.isArray(schema.required) && schema.required) || []);
  return Object.entries(props).map(([name, prop]) => ({
    name,
    type: Array.isArray(prop && prop.enum) ? prop.enum.join(' | ') : (prop && prop.type) || 'any',
    required: required.has(name) ? 'yes' : 'no',
    description: (prop && prop.description) || '',
  }));
}

const FIELD_COLUMNS = [
  { title: 'FIELD', key: 'name' },
  { title: 'TYPE', key: 'type', max: 40 },
  { title: 'REQUIRED', key: 'required' },
  { title: 'MEANING', key: 'description', max: 80 },
];

const actions = {
  name: 'actions',
  group: 'Everything else',
  summary: 'List the actions this server offers, or describe one',
  usage: 'orkosi actions [<name>]',
  args: [{ name: 'name', required: false, help: 'An action, to see its description and its input' }],
  examples: ['orkosi actions', 'orkosi actions deploy_product', 'orkosi actions --json'],
  async run(ctx) {
    const { byName, body } = await discover(ctx.client);
    const name = ctx.args[0];
    if (!name) {
      return ctx.out.emit(body, () => {
        const rows = [...byName.values()];
        ctx.out.line(rows.length ? ctx.out.table(ACTION_COLUMNS, rows) : 'This server offers no actions.');
      });
    }
    const row = byName.get(name);
    if (!row)
      throw new CliError(`This Orkosi server does not offer the action "${clean(name)}".`, {
        code: 'ACTION_NOT_OFFERED',
        hint: 'Run "orkosi actions" to see what it offers.',
      });
    return ctx.out.emit({ data: row }, () => {
      ctx.out.line(`${clean(row.name)}: ${clean(row.title || '')}`);
      ctx.out.line(
        `Kind: ${clean(row.access)}; needs the scope ${clean(row.scope)}; this key may run it: ${row.allowed === false ? 'no' : 'yes'}`,
      );
      if (row.description) ctx.out.line(`\n${clean(row.description, true)}`);
      const fields = fieldRows(row.input_schema);
      ctx.out.line(fields.length ? `\n${ctx.out.table(FIELD_COLUMNS, fields)}` : '\nIt takes no input.');
    });
  },
};

const action = {
  name: 'action',
  group: 'Everything else',
  summary: 'Run any action this server offers',
  usage: "orkosi action <name> [--input '<json>'] [--yes]",
  description:
    '"orkosi actions" lists them and "orkosi actions <name>" shows the input of one. When the server asks for a confirmation you are shown what will happen and asked first; --yes answers for you.',
  args: [{ name: 'name', required: true, help: 'The name of the action, as "orkosi actions" lists it' }],
  options: { input: { type: 'string', value: 'json', help: 'The input of the action, as a JSON object' } },
  examples: [
    'orkosi action get_launch_checklist --input \'{"product_slug":"my-app"}\'',
    'orkosi action deploy_product --input \'{"product_slug":"my-app","environment":"dev"}\' --yes --json',
  ],
  async run(ctx) {
    const input = parseInput(ctx.flags.input);
    await requireAction(ctx.client, ctx.args[0], null);
    showActionResult(ctx, await runAction(ctx, ctx.args[0], input));
  },
};

module.exports = [actions, action];
