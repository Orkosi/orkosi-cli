'use strict';

/**
 * lib/commands/hosting.js: the hosting commands that run a bridged action of the public API.
 *
 * Every command here is one row: the action it runs and the role of each argument. There is no code per command:
 * run() reads GET /actions (so an action this server does not offer is said in words), matches each role to the
 * field the action's own schema declares, posts to /actions/<name> and, when the action is a change, asks before
 * the confirmation is sent (../actions.js). "orkosi action <name>" runs any action the same way.
 */

const { requireAction, parseInput, buildInput, runAction, showActionResult } = require('../actions');
const { readSecret } = require('../prompt');
const { usage } = require('../errors');

const PRODUCT = { name: 'product', role: 'product', required: true, help: 'The slug or the name of the product' };
const INPUT = { type: 'string', value: 'json', help: 'More input for the action, as a JSON object' };
const ENV = { type: 'string', value: 'name', role: 'environment', help: 'The environment: dev or production' };

/**
 * One command that runs one action.
 * @param {{ name: string, action: string, group?: string, summary: string, usage: string, description?: string,
 *   args?: Array<{ name: string, role: string, required?: boolean, help?: string }>,
 *   options?: Record<string, { type: string, role: string, value?: string, help?: string }>, (a boolean option is
 *   a switch; any other takes a value, which becomes the type the action's schema asks for)
 *   defaults?: Record<string, unknown>, examples: string[],
 *   prepare?: (ctx: any, values: Record<string, unknown>, build: (given: Record<string, unknown>) => any) =>
 *   Promise<void> }} spec
 */
function actionCommand({ group = 'Hosting', args = [PRODUCT], options = {}, defaults = {}, prepare, ...spec }) {
  return {
    ...spec,
    group,
    args,
    options: { ...options, input: INPUT },
    async run(ctx) {
      const row = await requireAction(ctx.client, spec.action, spec.name);
      const values = {};
      args.forEach((arg, i) => {
        if (ctx.args[i] !== undefined) values[arg.role] = ctx.args[i];
      });
      for (const [flag, option] of Object.entries(options)) {
        if (ctx.flags[flag] !== undefined) values[option.role] = ctx.flags[flag];
      }
      const extra = parseInput(ctx.flags.input);
      const ways = Object.fromEntries(Object.entries(options).map(([flag, option]) => [option.role, `--${flag}`]));
      const build = (given) => buildInput(row, given, extra, defaults, ways);
      if (prepare) await prepare(ctx, values, build);
      showActionResult(ctx, await runAction(ctx, spec.action, build(values)));
    },
  };
}

/**
 * The value of "orkosi env set". `NAME=value` in one word is read as the name and the value (the form other command
 * lines use; a variable name never holds "="). Left off the command line, it is asked for without showing it.
 */
async function askForValue(ctx, values, build) {
  const joined = values.value === undefined ? /^([^=]+)=([\s\S]*)$/.exec(String(values.name ?? '')) : null;
  if (joined) {
    values.name = joined[1];
    values.value = joined[2];
  }
  if (values.value !== undefined) return;
  build({ ...values, value: 'x' }); // the rest of the command line must be right before a person is asked to type
  values.value = await readSecret(ctx.io, `Value of ${values.name} (not shown): `);
  if (values.value === '') throw usage('No value given.');
  ctx.secrets.push(values.value);
}

const CHANGE =
  'When the server asks for a confirmation you are shown what will happen and asked first; --yes answers for you.';
const WHICH = 'Say which environment with --env: a change to the hosting is never aimed by a default.';

module.exports = [
  actionCommand({
    name: 'deploy',
    action: 'deploy_product',
    summary: 'Deploy the latest code of a product',
    usage: 'orkosi deploy <product> [--env dev|production] [--yes]',
    description: `Deploys to the test copy (dev) unless --env production is given. ${CHANGE}`,
    options: { env: ENV },
    defaults: { environment: 'dev' },
    examples: ['orkosi deploy my-app', 'orkosi deploy my-app --env production --yes'],
  }),
  actionCommand({
    name: 'promote',
    action: 'promote_to_production',
    summary: 'Release what is on the test copy (dev) to production',
    usage: 'orkosi promote <product> [--yes]',
    description: CHANGE,
    examples: ['orkosi promote my-app', 'orkosi promote my-app --yes --json'],
  }),
  actionCommand({
    name: 'rollback',
    action: 'rollback_deployment',
    summary: 'Go back to an earlier deployment',
    usage: 'orkosi rollback <product> [<deployment>] --env dev|production [--yes]',
    description: `"orkosi deployments list" shows the deployments to go back to; without one it is the previous successful deployment. ${WHICH} ${CHANGE}`,
    args: [PRODUCT, { name: 'deployment', role: 'deployment', help: 'The id of the deployment to go back to' }],
    options: { env: ENV },
    examples: ['orkosi rollback my-app --env production', 'orkosi rollback my-app 412 --env production --yes'],
  }),
  actionCommand({
    name: 'pause',
    action: 'pause_hosting',
    summary: 'Pause the hosting of a product',
    usage: 'orkosi pause <product> --env dev|production [--yes]',
    description: `${WHICH} ${CHANGE}`,
    options: { env: ENV },
    examples: ['orkosi pause my-app --env dev', 'orkosi pause my-app --env production --yes'],
  }),
  actionCommand({
    name: 'resume',
    action: 'resume_hosting',
    summary: 'Resume the hosting of a paused product',
    usage: 'orkosi resume <product> --env dev|production [--yes]',
    description: `${WHICH} ${CHANGE}`,
    options: { env: ENV },
    examples: ['orkosi resume my-app --env dev', 'orkosi resume my-app --env production --yes'],
  }),
  actionCommand({
    name: 'deployments list',
    action: 'list_deployments',
    summary: 'List the deployments of a product',
    usage: 'orkosi deployments list <product> [--env dev|production] [--limit <n>]',
    options: { env: ENV, limit: { type: 'string', value: 'n', role: 'limit', help: 'How many to list' } },
    examples: ['orkosi deployments list my-app', 'orkosi deployments list my-app --env dev --limit 5 --json'],
  }),
  actionCommand({
    name: 'logs build',
    action: 'get_build_log',
    summary: 'Show why the latest build of a product failed, from its build log',
    usage: 'orkosi logs build <product> [--env dev|production]',
    options: { env: ENV },
    examples: ['orkosi logs build my-app', 'orkosi logs build my-app --env production --json'],
  }),
  actionCommand({
    name: 'logs runtime',
    action: 'get_runtime_logs',
    summary: 'Show what the running product logged',
    usage:
      'orkosi logs runtime <product> [--env dev|production] [--lines <n>] [--minutes <n>] [--filter <text>] [--errors-only]',
    description:
      'The lines are what the product itself printed and can hold personal data or secrets it logged: mind where you paste them.',
    options: {
      env: ENV,
      lines: { type: 'string', value: 'n', role: 'lines', help: 'How many lines to show' },
      minutes: { type: 'string', value: 'n', role: 'minutes', help: 'How many minutes to look back' },
      filter: { type: 'string', value: 'text', role: 'filter', help: 'Only the lines that contain this text' },
      'errors-only': { type: 'boolean', role: 'errors_only', help: 'Only the lines that look like an error' },
    },
    examples: [
      'orkosi logs runtime my-app',
      'orkosi logs runtime my-app --env dev --lines 200 --minutes 60 --errors-only',
      'orkosi logs runtime my-app --filter "/api/checkout" --json',
    ],
  }),
  actionCommand({
    name: 'metrics',
    action: 'get_hosting_metrics',
    summary: 'Show the hosting numbers of a product',
    usage: 'orkosi metrics <product> [--env dev|production] [--range 1h|24h|7d]',
    options: {
      env: ENV,
      range: { type: 'string', value: 'range', role: 'range', help: 'The time range: 1h, 24h or 7d' },
    },
    examples: ['orkosi metrics my-app', 'orkosi metrics my-app --env dev --range 7d --json'],
  }),
  actionCommand({
    name: 'env list',
    action: 'list_env_vars',
    summary: 'List the names of the environment variables of a product (never a value)',
    usage: 'orkosi env list <product>',
    examples: ['orkosi env list my-app', 'orkosi env list my-app --json'],
  }),
  actionCommand({
    name: 'env set',
    action: 'set_env_var',
    summary: 'Set an environment variable of a product',
    usage:
      'orkosi env set <product> <NAME> [<value>] --env dev|production [--yes]\n       orkosi env set <product> <NAME>=<value> --env dev|production [--yes]',
    description: `For values that are not secrets (a flag, a public address, a mode): the server refuses a secret through this door, add those on the Config vars page of the product. Leave the value out and it is asked for without being shown (or read from the first line piped in). ${WHICH} ${CHANGE}`,
    args: [
      PRODUCT,
      { name: 'NAME', role: 'name', required: true, help: 'The name of the variable' },
      { name: 'value', role: 'value', help: 'Its value; asked for when left out' },
    ],
    options: { env: ENV },
    prepare: askForValue,
    examples: [
      'orkosi env set my-app API_BASE_URL https://api.example.com --env production',
      'orkosi env set my-app FEATURE_NEW_CHECKOUT true --env dev --yes',
      'orkosi env set my-app FEATURE_NEW_CHECKOUT=true --env dev',
    ],
  }),
  actionCommand({
    name: 'env unset',
    action: 'delete_env_var',
    summary: 'Remove an environment variable of a product',
    usage: 'orkosi env unset <product> <NAME> --env dev|production [--yes]',
    description: `${WHICH} ${CHANGE}`,
    args: [PRODUCT, { name: 'NAME', role: 'name', required: true, help: 'The name of the variable' }],
    options: { env: ENV },
    examples: ['orkosi env unset my-app OLD_FLAG --env dev', 'orkosi env unset my-app OLD_FLAG --env production --yes'],
  }),
  actionCommand({
    name: 'domains list',
    action: 'list_domains',
    summary: 'List the domains of a product',
    usage: 'orkosi domains list <product>',
    examples: ['orkosi domains list my-app', 'orkosi domains list my-app --json'],
  }),
  actionCommand({
    name: 'domains add',
    action: 'add_domain',
    summary: 'Add a domain you already own to a product',
    usage: 'orkosi domains add <product> <domain> [--env dev|production] [--yes]',
    description: `What you are shown before you confirm names the plan allowance and the one-time setup fee; the answer carries the DNS records to create. ${CHANGE}`,
    args: [
      PRODUCT,
      { name: 'domain', role: 'domain', required: true, help: 'The domain, for example www.example.com' },
    ],
    options: { env: ENV },
    examples: ['orkosi domains add my-app www.example.com', 'orkosi domains add my-app www.example.com --yes --json'],
  }),
];
