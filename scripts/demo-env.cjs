#!/usr/bin/env node
'use strict';

const { chmodSync, existsSync, readFileSync, writeFileSync } = require('node:fs');
const { join, resolve } = require('node:path');

const { DEMO_ENV_FILE_NAME, buildDemoEnvContent } = require('./lib/demo-env.cjs');
const { generateMcpToken } = require('./lib/mcp-token.cjs');

const main = () => {
  const args = process.argv.slice(2);
  const unknown = args.filter((arg) => arg !== '--force');

  if (unknown.length > 0) {
    process.stderr.write(`Usage: pnpm demo:init [--force]\nUnknown arguments: ${unknown.join(' ')}\n`);
    process.exit(1);
  }

  const repoRoot = resolve(__dirname, '..');
  const ownerEnvPath = join(repoRoot, '.env');
  const demoEnvPath = join(repoRoot, DEMO_ENV_FILE_NAME);

  if (!existsSync(ownerEnvPath)) {
    throw new Error('Missing .env. Run `pnpm project:setup` (or `pnpm project:setup:host-dev`) first.');
  }

  if (existsSync(demoEnvPath) && !args.includes('--force')) {
    throw new Error(`${DEMO_ENV_FILE_NAME} already exists. Pass --force to regenerate it (rotates the demo MCP token).`);
  }

  writeFileSync(
    demoEnvPath,
    buildDemoEnvContent(readFileSync(ownerEnvPath, 'utf8'), {
      token: generateMcpToken(),
      generatedAt: new Date(),
    }),
    'utf8',
  );
  chmodSync(demoEnvPath, 0o600);

  process.stdout.write([
    `Wrote ${DEMO_ENV_FILE_NAME}. Next:`,
    '  EXOMEM_ENV_FILE=.env.demo pnpm demo:seed     # create, migrate and fill the demo database',
    '  EXOMEM_ENV_FILE=.env.demo pnpm mcp:http      # serve it in demo mode on its own port',
    '',
  ].join('\n'));
};

try {
  main();
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
}
