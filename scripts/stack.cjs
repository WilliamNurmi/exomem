#!/usr/bin/env node
'use strict';

const { resolve } = require('node:path');

const { runComposeStackCommand } = require('./lib/compose-stack.cjs');

const main = async () => {
  const commandName = process.argv[2];
  if (commandName === undefined) {
    process.stderr.write('Usage: node ./scripts/stack.cjs <up|down|logs|status>\n');
    process.exit(1);
  }

  try {
    await runComposeStackCommand({
      repoRoot: resolve(__dirname, '..'),
      cwd: process.cwd(),
      baseEnvironment: process.env,
      commandName,
    });
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  }
};

void main();
