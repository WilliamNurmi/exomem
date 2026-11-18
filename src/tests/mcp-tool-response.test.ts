import { strict as assert } from 'node:assert';
import test from 'node:test';

import { createToolSuccessResult } from '../mcp/tools/tool-response';

const firstText = (result: { readonly content: readonly { readonly type: string; readonly text?: string }[] }): string => {
  const first = result.content[0];

  assert.equal(first.type, 'text');
  return first.text ?? '';
};

void test('tool success result keeps structured payload and uses compact text fallback', () => {
  const payload = {
    hits: [{ id: 'record-1', text: 'hello' }],
  };
  const result = createToolSuccessResult(payload);

  assert.deepEqual(result.structuredContent, payload);
  assert.notEqual(firstText(result), JSON.stringify(payload, null, 2));
});

void test('tool success result enforces content text budget with truncation hint', () => {
  const payload = {
    value: 'ok',
  };
  const result = createToolSuccessResult(payload, {
    text: 'x'.repeat(20_000),
  });
  const text = firstText(result);

  assert.ok(text.length <= 12_000);
  assert.match(text, /\[truncated to keep MCP payload stable\]/u);
  assert.deepEqual(result.structuredContent, payload);
});

void test('tool success result appends image content after the text block', () => {
  const result = createToolSuccessResult({ value: 'ok' }, {
    text: 'body',
    images: [{ data: 'aGVsbG8=', mimeType: 'image/jpeg' }],
  });

  assert.deepEqual(
    result.content.map((block) => block.type),
    ['text', 'image'],
  );
  assert.deepEqual(result.content[1], { type: 'image', data: 'aGVsbG8=', mimeType: 'image/jpeg' });
});
