import { strict as assert } from 'node:assert';
import test from 'node:test';

import { parseRoamGraph } from '../ingestion/roam/parse';
import { renderRoamViews } from '../ingestion/roam/render';
import { validateRoamExportShape } from '../ingestion/roam/validation';

void test('renderRoamViews renders embeds and stays cycle-safe', () => {
  const pages = validateRoamExportShape(
    [
      {
        uid: 'page_1',
        title: 'Home',
        'edit-time': 1700000000000,
        children: [
          {
            uid: 'b1',
            string: '{{embed: ((b2))}}',
            'edit-time': 1700000000001,
          },
          {
            uid: 'b2',
            string: '{{embed: ((b1))}}',
            'edit-time': 1700000000002,
          },
        ],
      },
    ],
    'fixture.json',
  );
  const parsed = parseRoamGraph(pages, {});
  const rendered = renderRoamViews({
    pages: parsed.pages,
    blocks: parsed.blocks,
    constraints: {
      maxEmbedDepth: 4,
      maxExpandedNodes: 20,
      maxOutputChars: 1000,
    },
    forceRenderAllBlocks: false,
  });

  const blockView = rendered.blockViews.find((view) => view.blockUid === 'b1');

  assert.ok(blockView);
  assert.equal(blockView.shouldPersistRendered, true);
  assert.notEqual(blockView.canonicalText, blockView.renderedText);
  assert.ok(
    rendered.warnings.some((warning) => warning.code === 'render_embed_cycle'),
  );
  assert.ok(rendered.pageSections.length > 0);
  assert.ok(rendered.pageOutlines.length > 0);
});

void test('renderRoamViews enforces embed node cap per root block render', () => {
  const pages = validateRoamExportShape(
    [
      {
        uid: 'page_1',
        title: 'Home',
        'edit-time': 1700000000100,
        children: [
          {
            uid: 'b1',
            string: '{{embed: ((b3))}}',
            'edit-time': 1700000000101,
          },
          {
            uid: 'b2',
            string: '{{embed: ((b4))}}',
            'edit-time': 1700000000102,
          },
          {
            uid: 'b3',
            string: 'Leaf three',
            'edit-time': 1700000000103,
          },
          {
            uid: 'b4',
            string: 'Leaf four',
            'edit-time': 1700000000104,
          },
        ],
      },
    ],
    'fixture.json',
  );
  const parsed = parseRoamGraph(pages, {});
  const rendered = renderRoamViews({
    pages: parsed.pages,
    blocks: parsed.blocks,
    constraints: {
      maxEmbedDepth: 4,
      maxExpandedNodes: 1,
      maxOutputChars: 1000,
    },
    forceRenderAllBlocks: false,
  });
  const blockViewB1 = rendered.blockViews.find((view) => view.blockUid === 'b1');
  const blockViewB2 = rendered.blockViews.find((view) => view.blockUid === 'b2');

  assert.ok(blockViewB1);
  assert.ok(blockViewB2);
  assert.ok(blockViewB1.renderedText.includes('Leaf three'));
  assert.ok(blockViewB2.renderedText.includes('Leaf four'));
  assert.equal(
    rendered.warnings.some((warning) => warning.code === 'render_embed_node_cap'),
    false,
  );
});

void test('renderRoamViews strips nested Roam emphasis and keeps strikethrough', () => {
  const pages = validateRoamExportShape(
    [
      {
        uid: 'page_1',
        title: 'Home',
        'edit-time': 1700000001000,
        children: [
          {
            uid: 'b1',
            string: '^^**Reviewing the [prototype](((b2)))**^^ ~~still testing~~',
            'edit-time': 1700000001001,
          },
          {
            uid: 'b2',
            string: 'fixture details',
            'edit-time': 1700000001002,
          },
        ],
      },
    ],
    'fixture.json',
  );
  const parsed = parseRoamGraph(pages, {});
  const rendered = renderRoamViews({
    pages: parsed.pages,
    blocks: parsed.blocks,
    constraints: {
      maxEmbedDepth: 4,
      maxExpandedNodes: 20,
      maxOutputChars: 1000,
    },
    forceRenderAllBlocks: false,
  });

  const blockView = rendered.blockViews.find((view) => view.blockUid === 'b1');

  assert.ok(blockView);
  assert.equal(
    blockView.renderedText,
    'Reviewing the prototype (fixture details) ~~still testing~~',
  );
  assert.equal(blockView.renderedText.includes('^^'), false);
  assert.equal(blockView.renderedText.includes('**'), false);
  assert.equal(blockView.renderedText.includes('__'), false);
});

void test('renderRoamViews applies explicit char safety cap without ellipsis', () => {
  const pages = validateRoamExportShape(
    [
      {
        uid: 'page_1',
        title: 'Home',
        'edit-time': 1700000002000,
        children: [
          {
            uid: 'b1',
            string: 'This is a very long rendered block output that should be capped.',
            'edit-time': 1700000002001,
          },
        ],
      },
    ],
    'fixture.json',
  );
  const parsed = parseRoamGraph(pages, {});
  const rendered = renderRoamViews({
    pages: parsed.pages,
    blocks: parsed.blocks,
    constraints: {
      maxEmbedDepth: 4,
      maxExpandedNodes: 20,
      maxOutputChars: 18,
    },
    forceRenderAllBlocks: false,
  });
  const blockView = rendered.blockViews.find((view) => view.blockUid === 'b1');

  assert.ok(blockView);
  assert.equal(blockView.renderedText.length, 18);
  assert.equal(blockView.renderedText.includes('…'), false);
  assert.ok(
    rendered.warnings.some((warning) => warning.code === 'render_output_char_cap'),
  );
});

void test('renderRoamViews builds page outline view from page title and top-level rendered bullets only', () => {
  const pages = validateRoamExportShape(
    [
      {
        uid: 'page_1',
        title: 'Home',
        'edit-time': 1700000003000,
        children: [
          {
            uid: 'b1',
            string: 'Parent',
            'edit-time': 1700000003001,
            children: [
              {
                uid: 'b2',
                string: 'Nested child',
                'edit-time': 1700000003002,
              },
            ],
          },
          {
            uid: 'b3',
            string: 'Sibling top level',
            'edit-time': 1700000003003,
          },
        ],
      },
    ],
    'fixture.json',
  );
  const parsed = parseRoamGraph(pages, {});
  const rendered = renderRoamViews({
    pages: parsed.pages,
    blocks: parsed.blocks,
    constraints: {
      maxEmbedDepth: 4,
      maxExpandedNodes: 20,
      maxOutputChars: 1000,
    },
    forceRenderAllBlocks: false,
  });
  const outline = rendered.pageOutlines.find((entry) => entry.pageUid === 'page_1');

  assert.ok(outline);
  assert.deepEqual(
    outline.lines.map((line) => line.text),
    ['Home', '- Parent', '- Sibling top level'],
  );
  assert.equal(outline.text.includes('Nested child'), false);
});
