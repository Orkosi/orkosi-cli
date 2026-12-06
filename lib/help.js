'use strict';

/**
 * lib/help.js: the text of "orkosi --help", "orkosi <command> --help" and "orkosi <family>" (products, logs,
 * env ...), written from the command rows of ./commands so the help cannot name a command that does not exist.
 */

const { COMMANDS, GROUPS, familyOf } = require('./commands');
const { DEFAULT_API_URL, KEY_ENV, URL_ENV } = require('./config');

/** The options every command takes. `value` names what follows the flag in the help. */
const GLOBAL_OPTIONS = Object.freeze({
  json: { type: 'boolean', help: 'Print the answer of the API as JSON on stdout, and nothing else' },
  yes: { type: 'boolean', short: 'y', help: 'Answer yes when a change asks for a confirmation' },
  debug: { type: 'boolean', help: 'Print the method, path, status and request id of each request on stderr' },
  timeout: { type: 'string', value: 'seconds', help: 'Give up on a request after this long (default 60)' },
  'api-url': { type: 'string', value: 'url', help: `The Orkosi server (default ${DEFAULT_API_URL})` },
  help: { type: 'boolean', short: 'h', help: 'Show this help' },
  version: { type: 'boolean', short: 'v', help: 'Show the version' },
});

/** Two columns: the left one padded to its widest entry. @param {Array<[string, string]>} rows */
function columns(rows) {
  const width = Math.max(0, ...rows.map(([left]) => left.length));
  return rows.map(([left, right]) => `  ${left.padEnd(width)}  ${right}`.trimEnd()).join('\n');
}

/** @param {Record<string, { type: string, short?: string, value?: string, help?: string }>} options */
function optionRows(options) {
  return Object.entries(options).map(([name, o]) => [
    `${o.short ? `-${o.short}, ` : ''}--${name}${o.type === 'string' ? ` <${o.value || 'value'}>` : ''}`,
    o.help || '',
  ]);
}

/** "orkosi --help". @param {string} version */
function overview(version) {
  const parts = [
    `orkosi ${version}: Orkosi from the command line`,
    'Usage: orkosi <command> [arguments] [options]',
    ...GROUPS.map((group) => {
      const rows = COMMANDS.filter((c) => c.group === group).map((c) => [c.name, c.summary]);
      return `${group}\n${columns(rows)}`;
    }),
    `Options\n${columns(optionRows(GLOBAL_OPTIONS))}`,
    `Environment\n${columns([
      [KEY_ENV, 'The API key, used before the saved one (for CI)'],
      [URL_ENV, `The Orkosi server (default ${DEFAULT_API_URL})`],
      ['NO_COLOR', 'Set it to print without colour'],
    ])}`,
    `Exit codes\n${columns([
      ['0', 'done'],
      ['1', 'the API refused it, or the command line was wrong'],
      ['2', 'not signed in'],
      ['130', 'cancelled at a prompt'],
    ])}`,
    'Run "orkosi <command> --help" for the arguments and an example of each command.',
  ];
  return `${parts.join('\n\n')}\n`;
}

/** "orkosi deploy --help". @param {any} command */
function commandHelp(command) {
  const parts = [`orkosi ${command.name}: ${command.summary}`, `Usage: ${command.usage}`];
  if (command.description) parts.push(command.description);
  const args = (command.args || []).map((a) => [`<${a.name}>`, `${a.help || ''}${a.required ? '' : ' (optional)'}`]);
  if (args.length) parts.push(`Arguments\n${columns(args)}`);
  parts.push(`Options\n${columns(optionRows({ ...(command.options || {}), ...GLOBAL_OPTIONS }))}`);
  if (command.examples && command.examples.length)
    parts.push(`Examples\n${command.examples.map((e) => `  ${e}`).join('\n')}`);
  if (command.action)
    parts.push(`Runs the action ${command.action} of the public API, when this server offers it ("orkosi actions").`);
  return `${parts.join('\n\n')}\n`;
}

/** "orkosi logs": the commands that start with that word. @param {string} word */
function familyHelp(word) {
  const rows = familyOf(word).map((c) => [c.name, c.summary]);
  return `Usage: orkosi ${word} <command> [arguments] [options]\n\n${columns(rows)}\n\nRun "orkosi ${word} <command> --help" for the arguments and an example.\n`;
}

module.exports = { GLOBAL_OPTIONS, overview, commandHelp, familyHelp };
