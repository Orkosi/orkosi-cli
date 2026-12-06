'use strict';

/**
 * lib/main.js: the orkosi command line. run(argv, io) reads the words, finds the command, runs it and answers
 * the exit code; it never calls process.exit and touches the outside only through `io` (the environment, the three
 * streams, fetch), so the tests drive the same code a terminal does.
 *
 *   orkosi [options] <command> [arguments]      orkosi --help | orkosi <command> --help | orkosi --version
 *
 * Exit codes: 0 done, 1 the API refused it or the command line was wrong, 2 not signed in, 130 cancelled at a
 * prompt (./errors.js). Errors go to stderr with the API's code, message and request id (./output.js).
 */

const { parseArgs } = require('node:util');
const { CliError, EXIT, usage, notSignedIn } = require('./errors');
const { resolveSettings } = require('./config');
const { createClient, DEFAULT_TIMEOUT_MS } = require('./http');
const { createOutput, printError } = require('./output');
const { redact } = require('./redact');
const { COMMANDS, FAMILIES, findCommand, familyOf } = require('./commands');
const { GLOBAL_OPTIONS, overview, commandHelp, familyHelp } = require('./help');

const VERSION = require('../package.json').version;
const MAX_TIMEOUT_S = 3600;

/** Only what parseArgs reads: the rows also carry the help text. */
const forParser = (options) =>
  Object.fromEntries(
    Object.entries(options).map(([name, o]) => [name, o.short ? { type: o.type, short: o.short } : { type: o.type }]),
  );

/** Every option any command takes, to tell a flag's value from a command word before the command is known. */
const EVERY_OPTION = forParser(Object.assign({}, ...COMMANDS.map((c) => c.options || {}), GLOBAL_OPTIONS));

/** @param {string[]} args @param {Record<string, any>} options @param {boolean} strict @param {string|null} helpFor */
function parse(args, options, strict, helpFor = null) {
  try {
    return parseArgs({ args, options, strict, allowPositionals: true });
  } catch (err) {
    if (err && typeof err.code === 'string' && err.code.startsWith('ERR_PARSE_ARGS'))
      throw usage(
        String(err.message).split('\n')[0].split('. To specify')[0],
        `Run "orkosi ${helpFor ? `${helpFor} ` : ''}--help" for the options.`,
      );
    throw err;
  }
}

/** --timeout in milliseconds. @param {string|undefined} raw */
function timeoutOf(raw) {
  if (raw === undefined) return DEFAULT_TIMEOUT_MS;
  const seconds = Number(raw);
  if (raw.trim() === '' || !Number.isFinite(seconds) || seconds <= 0 || seconds > MAX_TIMEOUT_S)
    throw usage(`--timeout must be a number of seconds, more than 0 and at most ${MAX_TIMEOUT_S}.`);
  return Math.round(seconds * 1000);
}

/** The words that are neither a command nor known. @param {string[]} words */
function unknownCommand(words) {
  if (FAMILIES.has(words[0])) {
    const names = familyOf(words[0]).map((c) => c.name.split(' ')[1]);
    const said =
      words.length > 1 ? `Unknown command "${words.slice(0, 2).join(' ')}".` : `"${words[0]}" is not complete.`;
    return usage(`${said} "orkosi ${words[0]}" takes: ${names.join(', ')}.`, `Run "orkosi ${words[0]} --help".`);
  }
  return usage(`Unknown command "${words[0]}".`, 'Run "orkosi --help" for the list of commands.');
}

/** The arguments a command got, checked against the ones it takes. @param {any} command @param {string[]} rest */
function checkArguments(command, rest) {
  const specs = command.args || [];
  const required = specs.filter((a) => a.required).length;
  if (rest.length < required) throw usage(`Missing <${specs[rest.length].name}>.`, `Usage: ${command.usage}`);
  if (rest.length > specs.length)
    throw usage(
      `Too many arguments: ${rest.length} given, "orkosi ${command.name}" takes ${specs.length}.`,
      `Usage: ${command.usage} (put a text with spaces in quotes)`,
    );
}

async function dispatch(argv, io, secrets) {
  const loose = parse(argv, EVERY_OPTION, false);
  const askedHelp = Boolean(loose.values.help) || loose.positionals[0] === 'help';
  const words = loose.positionals[0] === 'help' ? loose.positionals.slice(1) : loose.positionals;
  if (loose.values.version && !words.length) {
    io.stdout.write(`${VERSION}\n`);
    return EXIT.OK;
  }
  if (!words.length) {
    io.stdout.write(overview(VERSION));
    return EXIT.OK;
  }
  const found = findCommand(words);
  if (!found) {
    if (askedHelp && FAMILIES.has(words[0]) && words.length === 1) {
      io.stdout.write(familyHelp(words[0]));
      return EXIT.OK;
    }
    throw unknownCommand(words);
  }
  const { command } = found;
  if (askedHelp) {
    io.stdout.write(commandHelp(command));
    return EXIT.OK;
  }

  const { values, positionals } = parse(
    argv,
    forParser({ ...(command.options || {}), ...GLOBAL_OPTIONS }),
    true,
    command.name,
  );
  const rest = positionals.slice(command.name.split(' ').length);
  checkArguments(command, rest);

  const settings = resolveSettings(io.env, values, { tolerant: command.auth === false });
  if (settings.apiKey) secrets.push(settings.apiKey);
  if (command.auth !== false && !settings.apiKey) throw notSignedIn();

  const out = createOutput(io, { json: Boolean(values.json) });
  const timeoutMs = timeoutOf(values.timeout);
  const debug = values.debug ? (line) => io.stderr.write(`${line}\n`) : null;
  const clientFor = (apiKey) =>
    createClient({
      apiKey,
      apiUrl: settings.apiUrl,
      version: VERSION,
      fetchImpl: io.fetch,
      timeoutMs,
      retryDelayMs: io.retryDelayMs,
      debug,
    });
  if (settings.configReadableByOthers && settings.apiKeySource === 'config')
    out.note(
      `Warning: other users of this computer can read ${settings.configFile}. Run: chmod 600 ${settings.configFile}`,
    );

  await command.run({
    io,
    env: io.env,
    flags: values,
    args: rest,
    out,
    settings,
    secrets,
    clientFor,
    client: settings.apiKey ? clientFor(settings.apiKey) : null,
    version: VERSION,
  });
  return EXIT.OK;
}

/**
 * Run the command line.
 * @param {string[]} argv the words after "orkosi"
 * @param {{ env?: Record<string, string|undefined>, stdin?: any, stdout?: any, stderr?: any, fetch?: typeof fetch,
 *   retryDelayMs?: number }} [io] what the run may touch; a terminal's own by default
 * @returns {Promise<number>} the exit code
 */
async function run(argv, io = {}) {
  const full = {
    env: process.env,
    stdin: process.stdin,
    stdout: process.stdout,
    stderr: process.stderr,
    fetch,
    ...io,
  };
  /** Every value this run must never print: the key in use, a key typed at login, a value typed for "env set". */
  const secrets = [];
  try {
    return await dispatch(argv, full, secrets);
  } catch (err) {
    const known = err instanceof CliError;
    const shown = known ? err : new CliError(`Unexpected error: ${err && err.message}`, { code: 'UNEXPECTED' });
    printError(full, shown, { json: argv.includes('--json'), secrets });
    if (!known && argv.includes('--debug') && err && err.stack) full.stderr.write(`${redact(err.stack, secrets)}\n`);
    return shown.exitCode;
  }
}

module.exports = { run, VERSION };
