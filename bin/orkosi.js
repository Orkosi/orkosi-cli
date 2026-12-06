#!/usr/bin/env node
'use strict';

/**
 * bin/orkosi.js: the `orkosi` command. Everything it does is lib/main.js run(); this file only checks the
 * Node.js version, hands over the words and sets the exit code.
 *
 *   node bin/orkosi.js --help
 */

const major = Number(process.versions.node.split('.')[0]);
if (major < 20) {
  process.stderr.write(`orkosi needs Node.js 20 or newer (this is ${process.versions.node}).\n`);
  process.exit(1);
}

// "orkosi products list | head -1": the reader left, which is not an error of this command.
process.stdout.on('error', (err) => {
  if (err && err.code === 'EPIPE') process.exit(0);
  throw err;
});

require('../lib/main')
  .run(process.argv.slice(2))
  .then((code) => {
    process.exitCode = code;
  });
