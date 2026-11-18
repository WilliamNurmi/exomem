#!/usr/bin/env node
'use strict';

const { resolve } = require('node:path');

const { resolveWorkspaceEnvPath } = require('./lib/bootstrap.cjs');
const { ensureMcpToken, MCP_TOKEN_ENV_KEY } = require('./lib/mcp-token.cjs');

const main = () => {
  const args = process.argv.slice(2);
  const unknown = args.filter((arg) => !['--rotate', '--print'].includes(arg));

  if (unknown.length > 0) {
    process.stderr.write(`Usage: pnpm mcp:token [--rotate] [--print]\nUnknown arguments: ${unknown.join(' ')}\n`);
    process.exit(1);
  }

  const envPath = resolveWorkspaceEnvPath(resolve(__dirname, '..'));
  const result = ensureMcpToken(envPath, { rotate: args.includes('--rotate') });

  process.stdout.write(
    result.changed
      ? `Wrote a new ${MCP_TOKEN_ENV_KEY} to ${envPath}.\n`
      : `${MCP_TOKEN_ENV_KEY} already set in ${envPath}.\n`,
  );

  if (args.includes('--print')) {
    process.stdout.write(`${result.token}\n`);
  }
};

main();
