'use strict';

/**
 * lib/commands/index.js: every command of the orkosi command line, in the order the help lists them.
 *
 * A command is a row: { name, group, summary, usage, description?, args?, options?, examples, auth?, action?, run }.
 * `name` is one or two words ("deploy", "products list"); `auth: false` marks the two that work without a key.
 */

const COMMANDS = Object.freeze([
  ...require('./account'),
  ...require('./products'),
  ...require('./hosting'),
  ...require('./tasks'),
  ...require('./generic'),
]);

/** The order of the groups in "orkosi --help". */
const GROUPS = Object.freeze(['Account', 'Products', 'Hosting', 'Tasks', 'Everything else']);

const BY_NAME = new Map(COMMANDS.map((c) => [c.name, c]));
/** The first words that only make sense with a second one ("products", "logs", "env" ...). */
const FAMILIES = new Set(COMMANDS.filter((c) => c.name.includes(' ')).map((c) => c.name.split(' ')[0]));

/**
 * The command a list of words names: two words first ("logs build"), then one ("deploy").
 * @param {string[]} words
 * @returns {{ command: any, rest: string[] } | null}
 */
function findCommand(words) {
  const two = words.length >= 2 ? BY_NAME.get(`${words[0]} ${words[1]}`) : null;
  if (two) return { command: two, rest: words.slice(2) };
  const one = words.length >= 1 ? BY_NAME.get(words[0]) : null;
  return one ? { command: one, rest: words.slice(1) } : null;
}

/** The commands of a family ("products" → products list, products get). @param {string} word */
const familyOf = (word) => COMMANDS.filter((c) => c.name.split(' ')[0] === word);

module.exports = { COMMANDS, GROUPS, FAMILIES, findCommand, familyOf };
