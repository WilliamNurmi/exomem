import { strict as assert } from 'node:assert';
import test from 'node:test';

import { summarizeJsonRpc } from '../mcp/http-server';

void test('json-rpc log summaries are bounded and printable', () => {
  assert.equal(summarizeJsonRpc({ method: 'tools/call', params: { name: 'search' } }), 'tools/call:search');
  assert.equal(summarizeJsonRpc({ method: `x\n${'y'.repeat(100)}` }), `x?${'y'.repeat(62)}`);
  assert.equal(summarizeJsonRpc(Array.from({ length: 7 }, () => ({ method: 'ping' }))), 'ping,ping,ping,ping,ping,+2');
});
