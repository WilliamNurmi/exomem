'use strict';

const { randomBytes } = require('node:crypto');
const { chmodSync, existsSync, readFileSync, writeFileSync } = require('node:fs');

const { parseEnvContent, updateEnvContent } = require('./bootstrap.cjs');

const MCP_TOKEN_ENV_KEY = 'EXOMEM_MCP_TOKEN';
const MINIMUM_TOKEN_LENGTH = 32;

const generateMcpToken = () => randomBytes(32).toString('base64url');

// Writes EXOMEM_MCP_TOKEN into the .env file when it is missing or too short
// (or always with rotate) and returns whether the file changed.
const ensureMcpToken = (envPath, options = {}) => {
  const content = existsSync(envPath) ? readFileSync(envPath, 'utf8') : '';
  const current = parseEnvContent(content)[MCP_TOKEN_ENV_KEY] ?? '';

  if (options.rotate !== true && current.length >= MINIMUM_TOKEN_LENGTH) {
    return { changed: false, token: current };
  }

  const token = generateMcpToken();
  writeFileSync(envPath, updateEnvContent(content, { [MCP_TOKEN_ENV_KEY]: token }), 'utf8');
  chmodSync(envPath, 0o600);

  return { changed: true, token };
};

module.exports = {
  MCP_TOKEN_ENV_KEY,
  ensureMcpToken,
  generateMcpToken,
};
