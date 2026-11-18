import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import test from 'node:test';

import { REPOSITORY_ROOT } from '../config/repository-paths';
import { readMcpHttpConfig } from '../mcp/http-config';
import { DOGFOODING_LOG_PATH } from '../query/dogfooding';
import { DEFAULT_REMOTE_EXPOSURE_POLICY_PATH } from '../query/exposure-policy';

const TOKEN = 'a'.repeat(40);

void test('mcp http config falls back to registry defaults when only the token is set', () => {
  const config = readMcpHttpConfig({ EXOMEM_MCP_TOKEN: TOKEN });

  assert.deepEqual(config, {
    host: '127.0.0.1',
    port: 7411,
    token: TOKEN,
    policyChannels: ['relay'],
    demo: false,
    exposurePolicyPath: DEFAULT_REMOTE_EXPOSURE_POLICY_PATH,
    feedbackLogPath: DOGFOODING_LOG_PATH,
  });
});

void test('mcp http config resolves relative paths against the repository and parses overrides', () => {
  const config = readMcpHttpConfig({
    EXOMEM_MCP_TOKEN: TOKEN,
    EXOMEM_MCP_HTTP_PORT: '7412',
    EXOMEM_MCP_DEMO_MODE: 'true',
    DATABASE_URL: 'postgresql://localhost/exomem_demo',
    EXOMEM_MCP_POLICY_CHANNELS: 'direct,relay',
    EXOMEM_FEEDBACK_LOG_PATH: 'docs/dogfooding-log.demo.md',
    EXOMEM_REMOTE_EXPOSURE_PATH: 'config/remote-exposure.demo.json',
  });

  assert.equal(config.port, 7412);
  assert.equal(config.demo, true);
  assert.deepEqual(config.policyChannels, ['direct', 'relay']);
  assert.equal(config.feedbackLogPath, join(REPOSITORY_ROOT, 'docs/dogfooding-log.demo.md'));
  assert.equal(config.exposurePolicyPath, join(REPOSITORY_ROOT, 'config/remote-exposure.demo.json'));
  assert.throws(() => readMcpHttpConfig({}), /EXOMEM_MCP_TOKEN is not set/u);
});

void test('demo mode refuses an env whose database is not the derived _demo one', () => {
  assert.throws(
    () => readMcpHttpConfig({ EXOMEM_MCP_TOKEN: TOKEN, EXOMEM_MCP_DEMO_MODE: 'true', DATABASE_URL: 'postgresql://localhost/exomem' }),
    /Refusing to use database "exomem" as the demo workspace/u,
  );
  assert.throws(() => readMcpHttpConfig({ EXOMEM_MCP_TOKEN: TOKEN, EXOMEM_MCP_DEMO_MODE: 'true' }), /DATABASE_URL is not set/u);
});
