import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';

import {
  discoverObsidianVault,
  readAttachmentFileMetadata,
  readMarkdownFileGuarded,
} from '../ingestion/obsidian/discovery';
import {
  OBSIDIAN_BLOCK_CANONICAL_LAYER_KEY,
  OBSIDIAN_DEFAULT_CHUNK_LAYER_KEYS,
  OBSIDIAN_PAGE_OUTLINE_RENDERED_LAYER_KEY,
  OBSIDIAN_PAGE_RENDERED_SECTION_LAYER_KEY,
  OBSIDIAN_SHORT_FINAL_CHUNK_STRATEGY,
  OBSIDIAN_WINDOW_PROFILES,
  buildObsidianChunkDraftBundle,
  createObsidianChunkLayers,
} from '../ingestion/obsidian/layers';
import {
  OBSIDIAN_BLOCK_RECORD_TYPE_KEY,
  OBSIDIAN_PAGE_RECORD_TYPE_KEY,
  obsidianRecordIdentityKey,
} from '../ingestion/obsidian/identity';
import { isFullObsidianVaultImport } from '../ingestion/obsidian/ingester';
import { parseObsidianMarkdownFile, parseObsidianMarkdownFiles } from '../ingestion/obsidian/parse';
import {
  assertPersistableObsidianImportScope,
  resolveStaleObsidianRecordIds,
} from '../ingestion/obsidian/persistence';
import {
  deriveObsidianGraph,
  normalizeObsidianBlockExternalIds,
} from '../ingestion/obsidian/resolution';
import { renderObsidianViews } from '../ingestion/obsidian/render';
import { ObsidianReadMarkdownFile } from '../ingestion/obsidian/types';

const fixtureVaultPath = resolve(process.cwd(), 'src/tests/fixtures/obsidian-vault');

void test('discoverObsidianVault honors Obsidian ignore filters and system folders', async () => {
  const manifest = await discoverObsidianVault({
    vaultPath: fixtureVaultPath,
    includeGlobs: ['**/*'],
    excludeGlobs: [],
    honorObsidianIgnoreFilters: true,
    includeAttachments: true,
  });

  assert.deepEqual(
    manifest.markdownFiles.map((file) => file.relativePath),
    ['Home.md', 'LLM Generated.md', 'Project Alpha.md']
  );
  assert.deepEqual(
    manifest.attachmentFiles.map((file) => file.relativePath),
    ['Attachments/diagram.png']
  );
  assert.equal(manifest.appConfig.userIgnoreFilters[0], 'ignored/');
});

void test('readAttachmentFileMetadata computes attachment metadata', async () => {
  const directoryPath = await mkdtemp(join(tmpdir(), 'obsidian-attachment-'));
  const attachmentPath = join(directoryPath, 'clip.bin');
  const bytes = Buffer.from('attachment payload', 'utf8');

  try {
    await writeFile(attachmentPath, bytes);

    const metadata = await readAttachmentFileMetadata({
      relativePath: 'Attachments/clip.bin',
      absolutePath: attachmentPath,
      stat: buildFileStat(),
    });

    assert.equal(metadata.sha256, createHash('sha256').update(bytes).digest('hex'));
    assert.equal(metadata.mimeType, null);
  } finally {
    await rm(directoryPath, {
      recursive: true,
      force: true,
    });
  }
});

void test('Obsidian parsing resolves frontmatter, anchors, links, comments, tasks, and generated note filtering', async () => {
  const manifest = await discoverObsidianVault({
    vaultPath: fixtureVaultPath,
    includeGlobs: ['**/*'],
    excludeGlobs: [],
    honorObsidianIgnoreFilters: true,
    includeAttachments: true,
  });
  const markdownFiles = await Promise.all(
    manifest.markdownFiles.map((file) =>
      readMarkdownFileGuarded({
        file,
        failOnFileChangeDuringRead: true,
      })
    )
  );
  const parsed = parseObsidianMarkdownFiles({
    files: markdownFiles,
    includeLlmWiki: false,
    llmOwnedPathPrefixes: [],
  includeExomemGenerated: false,
    localTimezone: 'Europe/Helsinki',
  });
  const notes = normalizeObsidianBlockExternalIds(parsed.notes);
  const home = notes.find((note) => note.externalId === 'Home');
  const project = notes.find((note) => note.externalId === 'Project Alpha');

  assert.equal(parsed.skippedLlmOwnedCount, 1);
  assert.ok(home !== undefined);
  assert.ok(project !== undefined);
  assert.equal(home.commentCount, 1);
  assert.equal(home.tasks[0].checked, true);
  assert.equal(home.tags[0].tag, 'done');
  assert.equal(project.blocks[0].anchorId, 'alpha-block');
  assert.equal(project.blocks[0].text, 'Key duplicated insight.');
  assert.equal(home.links.length, 5);
});

void test('Obsidian parsing treats configured path roots as llm-owned', () => {
  const files = [
    buildMarkdownFile({
      relativePath: 'LLM/.archive/Old Plan.md',
      rawMarkdown: 'Archived generated plan without a frontmatter flag.',
    }),
    buildMarkdownFile({
      relativePath: 'Journal/Real Note.md',
      rawMarkdown: 'Handwritten note.',
    }),
  ];
  const excluded = parseObsidianMarkdownFiles({
    files,
    includeLlmWiki: false,
    llmOwnedPathPrefixes: ['LLM/'],
    includeExomemGenerated: false,
    localTimezone: 'Europe/Helsinki',
  });

  assert.deepEqual(
    excluded.notes.map((note) => note.externalId),
    ['Journal/Real Note'],
  );
  assert.equal(excluded.skippedLlmOwnedCount, 1);

  const included = parseObsidianMarkdownFiles({
    files,
    includeLlmWiki: true,
    llmOwnedPathPrefixes: ['LLM/'],
    includeExomemGenerated: false,
    localTimezone: 'Europe/Helsinki',
  });

  assert.equal(included.notes.length, 2);
  assert.equal(included.skippedLlmOwnedCount, 0);
});

void test('Obsidian parsing default-excludes exomem_generated notes independently of llm_owned', () => {
  const files = [
    buildMarkdownFile({
      relativePath: 'Transcripts/2026-01-01 12-00-00.md',
      rawMarkdown:
        '---\nexomem_generated: recordings-transcripts\n---\n\n- [🎧 0:00](file:///tmp/a.m4a) S1: Generated transcript turn.\n',
    }),
    buildMarkdownFile({
      relativePath: 'LLM/Wiki Page.md',
      rawMarkdown: '---\nllm_owned: true\n---\n\nGenerated wiki page.\n',
    }),
    buildMarkdownFile({
      relativePath: 'Journal/Real Note.md',
      rawMarkdown: 'Handwritten note.',
    }),
  ];
  const excluded = parseObsidianMarkdownFiles({
    files,
    includeLlmWiki: false,
    llmOwnedPathPrefixes: [],
    includeExomemGenerated: false,
    localTimezone: 'Europe/Helsinki',
  });

  assert.deepEqual(
    excluded.notes.map((note) => note.externalId),
    ['Journal/Real Note'],
  );
  assert.equal(excluded.skippedLlmOwnedCount, 1);
  assert.equal(excluded.skippedExomemGeneratedCount, 1);

  // The exomem_generated debug opt-in must not drag llm_owned notes along.
  const generatedIncluded = parseObsidianMarkdownFiles({
    files,
    includeLlmWiki: false,
    llmOwnedPathPrefixes: [],
    includeExomemGenerated: true,
    localTimezone: 'Europe/Helsinki',
  });

  assert.deepEqual(
    generatedIncluded.notes.map((note) => note.externalId).sort(),
    ['Journal/Real Note', 'Transcripts/2026-01-01 12-00-00'],
  );
  assert.equal(generatedIncluded.skippedLlmOwnedCount, 1);
  assert.equal(generatedIncluded.skippedExomemGeneratedCount, 0);
  assert.equal(
    generatedIncluded.notes.find((note) => note.externalId.startsWith('Transcripts/'))
      ?.frontmatter.exomemGenerated,
    'recordings-transcripts',
  );
});

void test('Obsidian comments preserve source line numbers and hide commented links', () => {
  const parsed = parseObsidianMarkdownFiles({
    files: [
      buildMarkdownFile({
        relativePath: 'Target.md',
        rawMarkdown: 'Target text.',
      }),
      buildMarkdownFile({
        relativePath: 'Commented.md',
        rawMarkdown: [
          '%%',
          'Hidden [[Target]] should not become a relation.',
          '%%',
          '# After comment',
          'Visible [[Target|target alias]] ^visible-anchor',
        ].join('\n'),
      }),
    ],
    includeLlmWiki: true,
    llmOwnedPathPrefixes: [],
  includeExomemGenerated: false,
    localTimezone: 'Europe/Helsinki',
  });
  const notes = normalizeObsidianBlockExternalIds(parsed.notes);
  const commented = notes.find((note) => note.externalId === 'Commented');
  const derivedGraph = deriveObsidianGraph({
    notes,
    attachmentPaths: [],
  });
  const rendered = renderObsidianViews({
    notes,
    derivedGraph,
    constraints: {
      maxEmbedDepth: 4,
      maxExpandedNodes: 100,
      maxOutputChars: 10000,
    },
    includeBlockRenderedViews: true,
    includePageRenderedSections: true,
    includePageOutlineRendered: true,
  });
  const renderedCommented = rendered.pageSections
    .filter((section) => section.pageExternalId === 'Commented')
    .flatMap((section) => section.lines);
  const visibleLine = renderedCommented.find((line) => line.text.includes('target alias'));

  assert.ok(commented !== undefined);
  assert.equal(commented.links.length, 1);
  assert.equal(commented.links[0].lineNumber, 5);
  assert.equal(commented.blocks[0].lineStart, 5);
  assert.equal(visibleLine?.metadata.line_number, 5);
  assert.equal(derivedGraph.relations.length, 2);
  assert.ok(
    derivedGraph.relations.every(
      (relation) =>
        relation.relationType === 'outline_parent' ||
        relation.fromExternalId !== 'Commented' ||
        relation.metadata.line_number === 5
    )
  );
});

void test('Obsidian parsing ignores links, tags, and tasks inside fenced code', () => {
  const parsed = parseObsidianMarkdownFiles({
    files: [
      buildMarkdownFile({
        relativePath: 'Target.md',
        rawMarkdown: 'Target text.',
      }),
      buildMarkdownFile({
        relativePath: 'Code.md',
        rawMarkdown: [
          '```markdown',
          '[[Target]] #fake',
          '- [x] Fake task #also-fake',
          'literal code ^fake-code-block',
          '[diagram](Attachments/diagram.png)',
          '```',
          'Visible [[Target]] #real',
          '- [ ] Real task',
          'Visible block ^real-block',
        ].join('\n'),
      }),
    ],
    includeLlmWiki: true,
    llmOwnedPathPrefixes: [],
  includeExomemGenerated: false,
    localTimezone: 'Europe/Helsinki',
  });
  const code = parsed.notes.find((note) => note.externalId === 'Code');

  assert.ok(code !== undefined);
  assert.equal(code.links.length, 1);
  assert.equal(code.links[0].lineNumber, 7);
  assert.equal(code.markdownLinks.length, 0);
  assert.deepEqual(
    code.tags.map((tag) => tag.tag),
    ['real']
  );
  assert.equal(code.tasks.length, 1);
  assert.equal(code.tasks[0].lineNumber, 8);
  assert.equal(code.blocks.length, 1);
  assert.equal(code.blocks[0].anchorId, 'real-block');
  assert.equal(code.blocks[0].lineStart, 9);
});

void test('Obsidian daily note dates honor the requested local timezone', () => {
  const helsinki = parseObsidianMarkdownFile(
    buildMarkdownFile({
      relativePath: '2026-01-06.md',
      rawMarkdown: 'Daily note.',
    }),
    'Europe/Helsinki'
  );
  const utc = parseObsidianMarkdownFile(
    buildMarkdownFile({
      relativePath: '2026-01-06.md',
      rawMarkdown: 'Daily note.',
    }),
    'UTC'
  );
  const folderDaily = parseObsidianMarkdownFile(
    buildMarkdownFile({
      relativePath: 'Daily/2026-01-06.md',
      rawMarkdown: 'Daily note.',
    }),
    'Europe/Helsinki'
  );

  assert.equal(helsinki.occurredAt?.toISOString(), '2026-01-05T22:00:00.000Z');
  assert.equal(utc.occurredAt?.toISOString(), '2026-01-06T00:00:00.000Z');
  assert.equal(folderDaily.occurredAt?.toISOString(), '2026-01-05T22:00:00.000Z');
});

void test('Obsidian rendered embeds recursively render target links and nested embeds', () => {
  const parsed = parseObsidianMarkdownFiles({
    files: [
      buildMarkdownFile({
        relativePath: 'Source.md',
        rawMarkdown: ['![[Target]]', '![[Target#^target-block]]'].join('\n'),
      }),
      buildMarkdownFile({
        relativePath: 'Target.md',
        rawMarkdown: [
          'Target links to [[Leaf|leaf alias]].',
          '![[Leaf]]',
          'Block links to [[Leaf|leaf alias]]. ^target-block',
        ].join('\n'),
      }),
      buildMarkdownFile({
        relativePath: 'Leaf.md',
        rawMarkdown: 'Leaf body.',
      }),
    ],
    includeLlmWiki: true,
    llmOwnedPathPrefixes: [],
  includeExomemGenerated: false,
    localTimezone: 'Europe/Helsinki',
  });
  const notes = normalizeObsidianBlockExternalIds(parsed.notes);
  const derivedGraph = deriveObsidianGraph({
    notes,
    attachmentPaths: [],
  });
  const rendered = renderObsidianViews({
    notes,
    derivedGraph,
    constraints: {
      maxEmbedDepth: 4,
      maxExpandedNodes: 100,
      maxOutputChars: 10000,
    },
    includeBlockRenderedViews: true,
    includePageRenderedSections: true,
    includePageOutlineRendered: true,
  });
  const renderedSource = rendered.pageSections
    .filter((section) => section.pageExternalId === 'Source')
    .map((section) => section.text)
    .join('\n');

  assert.match(renderedSource, /Target links to leaf alias\./u);
  assert.match(renderedSource, /Leaf body\./u);
  assert.match(renderedSource, /Block links to leaf alias\./u);
  assert.doesNotMatch(renderedSource, /\[\[/u);
});

void test('Obsidian block anchors on multiline list items render the containing list item', () => {
  const parsed = parseObsidianMarkdownFiles({
    files: [
      buildMarkdownFile({
        relativePath: 'Source.md',
        rawMarkdown: '- ![[Target#^target-block]] ^source-block',
      }),
      buildMarkdownFile({
        relativePath: 'Target.md',
        rawMarkdown: [
          '- When the first frost is forecast (event)',
          '  move the seedlings from the balcony to the hallway shelf',
          '  and cover the herb boxes with the old blanket',
          '',
          '  frostchecklist ^target-block',
        ].join('\n'),
      }),
    ],
    includeLlmWiki: true,
    llmOwnedPathPrefixes: [],
  includeExomemGenerated: false,
    localTimezone: 'Europe/Helsinki',
  });
  const notes = normalizeObsidianBlockExternalIds(parsed.notes);
  const target = notes.find((note) => note.externalId === 'Target');
  const targetBlock = target?.blocks[0];
  const derivedGraph = deriveObsidianGraph({
    notes,
    attachmentPaths: [],
  });
  const rendered = renderObsidianViews({
    notes,
    derivedGraph,
    constraints: {
      maxEmbedDepth: 4,
      maxExpandedNodes: 100,
      maxOutputChars: 10000,
    },
    includeBlockRenderedViews: true,
    includePageRenderedSections: true,
    includePageOutlineRendered: false,
  });
  const renderedSource = rendered.pageSections
    .filter((section) => section.pageExternalId === 'Source')
    .map((section) => section.text)
    .join('\n');

  assert.ok(targetBlock !== undefined);
  assert.equal(targetBlock.lineStart, 1);
  assert.equal(targetBlock.lineEnd, 5);
  assert.match(targetBlock.text, /When the first frost/u);
  assert.match(targetBlock.text, /frostchecklist/u);
  assert.match(renderedSource, /When the first frost/u);
  assert.match(renderedSource, /hallway shelf/u);
  assert.match(renderedSource, /frostchecklist/u);
  assert.notEqual(renderedSource, '- frostchecklist');
});

void test('Obsidian rendered sections omit local recording accessory-only lines', () => {
  const parsed = parseObsidianMarkdownFiles({
    files: [
      buildMarkdownFile({
        relativePath: 'Recording.md',
        rawMarkdown: [
          '- Rode for half an hour and dictated an observation.',
          '  [[🚲 Cycling|🚲]][🎧](file:///Users/example/recording.m4a)',
        ].join('\n'),
      }),
    ],
    includeLlmWiki: true,
    llmOwnedPathPrefixes: [],
  includeExomemGenerated: false,
    localTimezone: 'Europe/Helsinki',
  });
  const notes = normalizeObsidianBlockExternalIds(parsed.notes);
  const derivedGraph = deriveObsidianGraph({
    notes,
    attachmentPaths: [],
  });
  const rendered = renderObsidianViews({
    notes,
    derivedGraph,
    constraints: {
      maxEmbedDepth: 4,
      maxExpandedNodes: 100,
      maxOutputChars: 10000,
    },
    includeBlockRenderedViews: false,
    includePageRenderedSections: true,
    includePageOutlineRendered: true,
  });
  const renderedLines = rendered.pageSections.flatMap((section) => section.lines);
  const renderedText = rendered.pageSections.map((section) => section.text).join('\n');

  assert.equal(renderedLines.length, 1);
  assert.match(renderedText, /Rode for half an hour/u);
  assert.doesNotMatch(renderedText, /🚲/u);
  assert.doesNotMatch(renderedText, /🎧/u);
  assert.doesNotMatch(rendered.pageOutlines.map((outline) => outline.text).join('\n'), /🚲🎧/u);
});

void test('Obsidian rendered retrieval views omit low-information Markdown lines', () => {
  const parsed = parseObsidianMarkdownFiles({
    files: [
      buildMarkdownFile({
        relativePath: 'Noise.md',
        rawMarkdown: [
          'Intro sentence.',
          '---',
          '- #Time',
          '🚲🎧',
          '- Useful reflected sentence.',
        ].join('\n'),
      }),
    ],
    includeLlmWiki: true,
    llmOwnedPathPrefixes: [],
  includeExomemGenerated: false,
    localTimezone: 'Europe/Helsinki',
  });
  const notes = normalizeObsidianBlockExternalIds(parsed.notes);
  const derivedGraph = deriveObsidianGraph({
    notes,
    attachmentPaths: [],
  });
  const rendered = renderObsidianViews({
    notes,
    derivedGraph,
    constraints: {
      maxEmbedDepth: 4,
      maxExpandedNodes: 100,
      maxOutputChars: 10000,
    },
    includeBlockRenderedViews: false,
    includePageRenderedSections: true,
    includePageOutlineRendered: true,
  });
  const renderedText = rendered.pageSections.map((section) => section.text).join('\n');
  const outlineText = rendered.pageOutlines.map((outline) => outline.text).join('\n');

  assert.equal(renderedText, ['Intro sentence.', '- Useful reflected sentence.'].join('\n'));
  assert.doesNotMatch(renderedText, /---|#Time|🚲🎧/u);
  assert.doesNotMatch(outlineText, /---|#Time|🚲🎧/u);
});

void test('Obsidian rendered embeds honor nested embed depth caps', () => {
  const parsed = parseObsidianMarkdownFiles({
    files: [
      buildMarkdownFile({
        relativePath: 'Source.md',
        rawMarkdown: '![[Target]]',
      }),
      buildMarkdownFile({
        relativePath: 'Target.md',
        rawMarkdown: '![[Leaf]]',
      }),
      buildMarkdownFile({
        relativePath: 'Leaf.md',
        rawMarkdown: 'Leaf body.',
      }),
    ],
    includeLlmWiki: true,
    llmOwnedPathPrefixes: [],
  includeExomemGenerated: false,
    localTimezone: 'Europe/Helsinki',
  });
  const notes = normalizeObsidianBlockExternalIds(parsed.notes);
  const derivedGraph = deriveObsidianGraph({
    notes,
    attachmentPaths: [],
  });
  const rendered = renderObsidianViews({
    notes,
    derivedGraph,
    constraints: {
      maxEmbedDepth: 1,
      maxExpandedNodes: 100,
      maxOutputChars: 10000,
    },
    includeBlockRenderedViews: false,
    includePageRenderedSections: true,
    includePageOutlineRendered: false,
  });
  const renderedSource = rendered.pageSections
    .filter((section) => section.pageExternalId === 'Source')
    .map((section) => section.text)
    .join('\n');

  assert.equal(renderedSource, 'Leaf');
  assert.doesNotMatch(renderedSource, /Leaf body/u);
});

void test('Obsidian rendered embeds count sibling expansions against node caps', () => {
  const parsed = parseObsidianMarkdownFiles({
    files: [
      buildMarkdownFile({
        relativePath: 'Source.md',
        rawMarkdown: ['![[Alpha]]', '![[Beta]]', '![[Gamma]]'].join('\n'),
      }),
      buildMarkdownFile({
        relativePath: 'Alpha.md',
        rawMarkdown: 'Alpha body.',
      }),
      buildMarkdownFile({
        relativePath: 'Beta.md',
        rawMarkdown: 'Beta body.',
      }),
      buildMarkdownFile({
        relativePath: 'Gamma.md',
        rawMarkdown: 'Gamma body.',
      }),
    ],
    includeLlmWiki: true,
    llmOwnedPathPrefixes: [],
  includeExomemGenerated: false,
    localTimezone: 'Europe/Helsinki',
  });
  const notes = normalizeObsidianBlockExternalIds(parsed.notes);
  const derivedGraph = deriveObsidianGraph({
    notes,
    attachmentPaths: [],
  });
  const rendered = renderObsidianViews({
    notes,
    derivedGraph,
    constraints: {
      maxEmbedDepth: 4,
      maxExpandedNodes: 2,
      maxOutputChars: 10000,
    },
    includeBlockRenderedViews: false,
    includePageRenderedSections: true,
    includePageOutlineRendered: false,
  });
  const renderedSource = rendered.pageSections
    .filter((section) => section.pageExternalId === 'Source')
    .map((section) => section.text)
    .join('\n');

  assert.match(renderedSource, /Alpha body\./u);
  assert.match(renderedSource, /Beta body\./u);
  assert.match(renderedSource, /^Gamma$/mu);
  assert.doesNotMatch(renderedSource, /Gamma body\./u);
});

void test('Obsidian stale record detection compares record type and external id', () => {
  assert.deepEqual(
    resolveStaleObsidianRecordIds({
      activeRecordIdentities: [
        {
          recordTypeKey: OBSIDIAN_PAGE_RECORD_TYPE_KEY,
          externalId: 'foo',
        },
      ],
      storedRecords: [
        {
          id: 'active-page',
          recordTypeKey: OBSIDIAN_PAGE_RECORD_TYPE_KEY,
          externalId: 'foo',
        },
        {
          id: 'stale-block',
          recordTypeKey: OBSIDIAN_BLOCK_RECORD_TYPE_KEY,
          externalId: 'foo',
        },
      ],
    }),
    ['stale-block']
  );
});

void test('Obsidian full-vault import detection treats glob-filtered runs as limited', () => {
  assert.equal(
    isFullObsidianVaultImport({
      includeGlobs: ['**/*'],
      excludeGlobs: [],
      noteLimit: undefined,
      fileLimit: undefined,
    }),
    true
  );
  assert.equal(
    isFullObsidianVaultImport({
      includeGlobs: ['Daily/**'],
      excludeGlobs: [],
      noteLimit: undefined,
      fileLimit: undefined,
    }),
    false
  );
  assert.equal(
    isFullObsidianVaultImport({
      includeGlobs: ['**/*'],
      excludeGlobs: ['Private/**'],
      noteLimit: undefined,
      fileLimit: undefined,
    }),
    false
  );
  assert.equal(
    isFullObsidianVaultImport({
      includeGlobs: ['**/*'],
      excludeGlobs: [],
      noteLimit: 1,
      fileLimit: undefined,
    }),
    false
  );
});

void test('Obsidian limited non-dry-run imports are rejected before stale reconciliation', () => {
  assert.doesNotThrow(() => {
    assertPersistableObsidianImportScope({
      dryRun: true,
      fullVaultImport: false,
    });
  });
  assert.doesNotThrow(() => {
    assertPersistableObsidianImportScope({
      dryRun: false,
      fullVaultImport: true,
    });
  });
  assert.throws(() => {
    assertPersistableObsidianImportScope({
      dryRun: false,
      fullVaultImport: false,
    });
  }, /Refusing to persist a limited Obsidian import/u);
});

void test('Obsidian Markdown attachment links are selected as referenced assets', () => {
  const parsed = parseObsidianMarkdownFiles({
    files: [
      buildMarkdownFile({
        relativePath: 'Home.md',
        rawMarkdown: '![diagram](Attachments/diagram.png)',
      }),
      buildMarkdownFile({
        relativePath: 'Notes/Daily.md',
        rawMarkdown: '![foo](assets/foo.png)',
      }),
    ],
    includeLlmWiki: true,
    llmOwnedPathPrefixes: [],
  includeExomemGenerated: false,
    localTimezone: 'Europe/Helsinki',
  });
  const notes = normalizeObsidianBlockExternalIds(parsed.notes);
  const derivedGraph = deriveObsidianGraph({
    notes,
    attachmentPaths: ['Attachments/diagram.png', 'assets/foo.png', 'Notes/assets/foo.png'],
  });
  const targetAttachmentBySourcePath = derivedGraph.attachmentReferences.reduce<
    Readonly<Record<string, string | undefined>>
  >(
    (accumulator, reference) => ({
      ...accumulator,
      [reference.sourcePath]: reference.targetAttachmentPath,
    }),
    {}
  );

  assert.ok(derivedGraph.referencedAttachmentPaths.includes('Attachments/diagram.png'));
  assert.ok(derivedGraph.referencedAttachmentPaths.includes('Notes/assets/foo.png'));
  assert.equal(targetAttachmentBySourcePath['Home.md'], 'Attachments/diagram.png');
  assert.equal(targetAttachmentBySourcePath['Notes/Daily.md'], 'Notes/assets/foo.png');
  assert.ok(
    derivedGraph.attachmentReferences.every((reference) => reference.linkSyntax === 'markdown')
  );
});

void test('Obsidian Markdown remote URLs are not selected as referenced assets', () => {
  const parsed = parseObsidianMarkdownFiles({
    files: [
      buildMarkdownFile({
        relativePath: 'Home.md',
        rawMarkdown: [
          '![remote](https://example.com/diagram.png)',
          '![protocol-relative](//example.com/clip.png)',
        ].join('\n'),
      }),
    ],
    includeLlmWiki: true,
    llmOwnedPathPrefixes: [],
  includeExomemGenerated: false,
    localTimezone: 'Europe/Helsinki',
  });
  const notes = normalizeObsidianBlockExternalIds(parsed.notes);
  const derivedGraph = deriveObsidianGraph({
    notes,
    attachmentPaths: ['Attachments/diagram.png', 'Attachments/clip.png'],
  });

  assert.deepEqual(derivedGraph.attachmentReferences, []);
  assert.deepEqual(derivedGraph.referencedAttachmentPaths, []);
});

void test('Obsidian resolution and rendering strip syntax while preserving alias and embed semantics', async () => {
  const manifest = await discoverObsidianVault({
    vaultPath: fixtureVaultPath,
    includeGlobs: ['**/*'],
    excludeGlobs: [],
    honorObsidianIgnoreFilters: true,
    includeAttachments: true,
  });
  const markdownFiles = await Promise.all(
    manifest.markdownFiles.map((file) =>
      readMarkdownFileGuarded({
        file,
        failOnFileChangeDuringRead: true,
      })
    )
  );
  const attachmentFiles = await Promise.all(
    manifest.attachmentFiles.map(readAttachmentFileMetadata)
  );
  const parsed = parseObsidianMarkdownFiles({
    files: markdownFiles,
    includeLlmWiki: false,
    llmOwnedPathPrefixes: [],
  includeExomemGenerated: false,
    localTimezone: 'Europe/Helsinki',
  });
  const notes = normalizeObsidianBlockExternalIds(parsed.notes);
  const derivedGraph = deriveObsidianGraph({
    notes,
    attachmentPaths: attachmentFiles.map((file) => file.relativePath),
  });
  const rendered = renderObsidianViews({
    notes,
    derivedGraph,
    constraints: {
      maxEmbedDepth: 4,
      maxExpandedNodes: 100,
      maxOutputChars: 10000,
    },
    includeBlockRenderedViews: true,
    includePageRenderedSections: true,
    includePageOutlineRendered: true,
  });
  const renderedHome = rendered.pageSections
    .filter((section) => section.pageExternalId === 'Home')
    .map((section) => section.text)
    .join('\n');

  assert.equal(derivedGraph.unresolvedLinkCount, 0);
  assert.ok(derivedGraph.referencedAttachmentPaths.includes('Attachments/diagram.png'));
  assert.ok(
    derivedGraph.relations.some(
      (relation) => relation.relationType === 'ref_block' && relation.toExternalId === 'alpha-block'
    )
  );
  assert.match(renderedHome, /This points to the project/u);
  assert.match(renderedHome, /Plain block ref should render target: Key duplicated insight\./u);
  assert.doesNotMatch(renderedHome, /\[\[/u);
});

void test('Obsidian default chunk layers build page retrieval units without block chunks', async () => {
  const manifest = await discoverObsidianVault({
    vaultPath: fixtureVaultPath,
    includeGlobs: ['**/*'],
    excludeGlobs: [],
    honorObsidianIgnoreFilters: true,
    includeAttachments: true,
  });
  const markdownFiles = await Promise.all(
    manifest.markdownFiles.map((file) =>
      readMarkdownFileGuarded({
        file,
        failOnFileChangeDuringRead: true,
      })
    )
  );
  const parsed = parseObsidianMarkdownFiles({
    files: markdownFiles,
    includeLlmWiki: false,
    llmOwnedPathPrefixes: [],
  includeExomemGenerated: false,
    localTimezone: 'Europe/Helsinki',
  });
  const notes = normalizeObsidianBlockExternalIds(parsed.notes);
  const derivedGraph = deriveObsidianGraph({
    notes,
    attachmentPaths: manifest.attachmentFiles.map((file) => file.relativePath),
  });
  const rendered = renderObsidianViews({
    notes,
    derivedGraph,
    constraints: {
      maxEmbedDepth: 4,
      maxExpandedNodes: 100,
      maxOutputChars: 10000,
    },
    includeBlockRenderedViews: false,
    includePageRenderedSections: true,
    includePageOutlineRendered: true,
  });
  const activeVersionByRecordIdentity = notes
    .flatMap((note) => [
      {
        recordTypeKey: OBSIDIAN_PAGE_RECORD_TYPE_KEY,
        externalId: note.externalId,
      },
      ...note.blocks.map((block) => ({
        recordTypeKey: OBSIDIAN_BLOCK_RECORD_TYPE_KEY,
        externalId: block.externalId,
      })),
    ])
    .reduce<Readonly<Record<string, { readonly versionId: string }>>>(
      (accumulator, identity) => ({
        ...accumulator,
        [obsidianRecordIdentityKey(identity)]: {
          versionId: `version:${obsidianRecordIdentityKey(identity)}`,
        },
      }),
      {}
    );
  const defaultChunkLayers = createObsidianChunkLayers(OBSIDIAN_DEFAULT_CHUNK_LAYER_KEYS);
  const bundle = buildObsidianChunkDraftBundle({
    notes,
    renderedViews: rendered,
    activeVersionByRecordIdentity,
    chunkLayers: defaultChunkLayers,
  });
  const pageRenderedUnits = bundle.unitsByLayerKey[OBSIDIAN_PAGE_RENDERED_SECTION_LAYER_KEY];
  const homeRenderedUnits = pageRenderedUnits.filter(
    (unit) => unit.metadata.page_external_id === 'Home'
  );

  assert.equal(bundle.unitsByLayerKey[OBSIDIAN_BLOCK_CANONICAL_LAYER_KEY].length, 0);
  assert.ok(pageRenderedUnits.length > 0);
  assert.ok(bundle.unitsByLayerKey[OBSIDIAN_PAGE_OUTLINE_RENDERED_LAYER_KEY].length > 0);
  assert.deepEqual(
    defaultChunkLayers.flatMap((layer) => (layer.mode === 'windowed' ? layer.profiles : [])),
    [...OBSIDIAN_WINDOW_PROFILES, ...OBSIDIAN_WINDOW_PROFILES]
  );
  assert.ok(
    defaultChunkLayers.every(
      (layer) =>
        layer.mode === 'windowed' &&
        layer.shortFinalChunkStrategy === OBSIDIAN_SHORT_FINAL_CHUNK_STRATEGY
    )
  );
  assert.deepEqual(Array.from(new Set(homeRenderedUnits.map((unit) => unit.windowGroupKey))), [
    'obsidian:page:Home:rendered',
  ]);
});

void test('Obsidian rendered views preserve nested list indentation', () => {
  const parsed = parseObsidianMarkdownFiles({
    files: [
      buildMarkdownFile({
        relativePath: 'Nested.md',
        rawMarkdown: [
          '# Outline',
          '- Parent bullet',
          '\t- Tab child',
          '\t\t- [x] Tab grandchild task',
          '- Second parent',
          '    - Space child',
        ].join('\n'),
      }),
      buildMarkdownFile({
        relativePath: 'Headingless.md',
        rawMarkdown: ['- Root item', '\t- Nested item'].join('\n'),
      }),
    ],
    includeLlmWiki: true,
    llmOwnedPathPrefixes: [],
  includeExomemGenerated: false,
    localTimezone: 'Europe/Helsinki',
  });
  const notes = normalizeObsidianBlockExternalIds(parsed.notes);
  const derivedGraph = deriveObsidianGraph({
    notes,
    attachmentPaths: [],
  });
  const rendered = renderObsidianViews({
    notes,
    derivedGraph,
    constraints: {
      maxEmbedDepth: 4,
      maxExpandedNodes: 100,
      maxOutputChars: 10000,
    },
    includeBlockRenderedViews: false,
    includePageRenderedSections: true,
    includePageOutlineRendered: true,
  });
  const nestedSectionText = rendered.pageSections
    .filter((section) => section.pageExternalId === 'Nested')
    .map((section) => section.text)
    .join('\n');
  const headinglessOutline = rendered.pageOutlines.find(
    (outline) => outline.pageExternalId === 'Headingless'
  );

  assert.match(nestedSectionText, /^- Parent bullet$/mu);
  assert.match(nestedSectionText, /^ {2}- Tab child$/mu);
  assert.match(nestedSectionText, /^ {4}\[x\] Tab grandchild task$/mu);
  assert.match(nestedSectionText, /^ {4}- Space child$/mu);
  assert.ok(headinglessOutline !== undefined);
  assert.match(headinglessOutline.text, /^- Root item$/mu);
  assert.match(headinglessOutline.text, /^ {2}- Nested item$/mu);
});

const buildMarkdownFile = (input: {
  readonly relativePath: string;
  readonly rawMarkdown: string;
}): ObsidianReadMarkdownFile => ({
  relativePath: input.relativePath,
  absolutePath: resolve(fixtureVaultPath, input.relativePath),
  rawMarkdown: input.rawMarkdown,
  sha256: `sha256:${input.relativePath}:${input.rawMarkdown.length}`,
  preReadStat: buildFileStat(),
  postReadStat: buildFileStat(),
  stat: buildFileStat(),
});

const buildFileStat = () => ({
  sizeBytes: 0,
  mtimeMs: Date.UTC(2026, 0, 1),
  ctimeMs: Date.UTC(2026, 0, 1),
  mode: 0o100644,
});
