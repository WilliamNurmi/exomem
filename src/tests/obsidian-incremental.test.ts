import { strict as assert } from 'node:assert';
import test from 'node:test';
import { resolve } from 'node:path';

import {
  ObsidianChunkTuple,
  ObsidianStoredRecord,
  diffObsidianFilesAgainstStoredRawItems,
  fingerprintObsidianChunkTuples,
  planObsidianChunkSync,
  planObsidianRecordAction,
} from '../ingestion/obsidian/incremental';
import { buildObsidianRecordDrafts } from '../ingestion/obsidian/persistence';
import { parseObsidianMarkdownFile } from '../ingestion/obsidian/parse';
import { deriveObsidianGraph } from '../ingestion/obsidian/resolution';
import { renderObsidianViews } from '../ingestion/obsidian/render';
import { ObsidianReadMarkdownFile, ParsedObsidianNote } from '../ingestion/obsidian/types';

void test('Obsidian record plan classifies create, update, restore, and skip', () => {
  const stored: ObsidianStoredRecord = {
    recordId: 'record-1',
    recordTypeKey: 'note_page',
    externalId: 'Home',
    collectionId: 'collection-1',
    authorPersonId: null,
    currentVersionId: 'version-1',
    isDeleted: false,
    contentSignature: 'signature-a',
  };

  assert.deepEqual(
    planObsidianRecordAction({
      draftContentSignature: 'signature-a',
      stored: undefined,
      collectionId: 'collection-1',
    }),
    {
      action: 'create',
      needsNewVersion: true,
      isRestore: false,
    }
  );
  assert.deepEqual(
    planObsidianRecordAction({
      draftContentSignature: 'signature-a',
      stored,
      collectionId: 'collection-1',
    }),
    {
      action: 'skip',
      needsNewVersion: false,
      isRestore: false,
    }
  );
  assert.deepEqual(
    planObsidianRecordAction({
      draftContentSignature: 'signature-b',
      stored,
      collectionId: 'collection-1',
    }),
    {
      action: 'update',
      needsNewVersion: true,
      isRestore: false,
    }
  );
  assert.deepEqual(
    planObsidianRecordAction({
      draftContentSignature: 'signature-a',
      stored: {
        ...stored,
        isDeleted: true,
      },
      collectionId: 'collection-1',
    }),
    {
      action: 'update',
      needsNewVersion: false,
      isRestore: true,
    }
  );
  assert.deepEqual(
    planObsidianRecordAction({
      draftContentSignature: 'signature-a',
      stored: {
        ...stored,
        currentVersionId: null,
        contentSignature: null,
      },
      collectionId: 'collection-1',
    }),
    {
      action: 'update',
      needsNewVersion: true,
      isRestore: false,
    }
  );
  assert.deepEqual(
    planObsidianRecordAction({
      draftContentSignature: 'signature-a',
      stored,
      collectionId: 'collection-2',
    }),
    {
      action: 'update',
      needsNewVersion: false,
      isRestore: false,
    }
  );
});

void test('Obsidian file diff separates new, changed, and unchanged paths by sha', () => {
  const diff = diffObsidianFilesAgainstStoredRawItems({
    files: [
      { relativePath: 'A.md', sha256: 'sha-a' },
      { relativePath: 'B.md', sha256: 'sha-b-new' },
      { relativePath: 'C.md', sha256: 'sha-c' },
    ],
    latestBySourcePath: {
      'A.md': { rawItemId: 'raw-a', sha256: 'sha-a' },
      'B.md': { rawItemId: 'raw-b', sha256: 'sha-b-old' },
      'Gone.md': { rawItemId: 'raw-gone', sha256: 'sha-gone' },
    },
  });

  assert.deepEqual(diff.newPaths, ['C.md']);
  assert.deepEqual(diff.changedPaths, ['B.md']);
  assert.deepEqual(diff.unchangedPaths, ['A.md']);
});

const buildTuple = (overrides: Partial<ObsidianChunkTuple>): ObsidianChunkTuple => ({
  recordVersionId: 'version-1',
  chunkTypeKey: 'page_rendered_section',
  profileKey: 'window_200_100',
  chunkIndex: 0,
  chunkingVersion: 'obsidian_chunking_v2',
  textMd5: 'md5-a',
  ...overrides,
});

void test('Obsidian chunk fingerprints are order-insensitive and content-sensitive', () => {
  const first = buildTuple({ chunkIndex: 0, textMd5: 'md5-a' });
  const second = buildTuple({ chunkIndex: 1, textMd5: 'md5-b' });

  assert.equal(fingerprintObsidianChunkTuples([]), undefined);
  assert.equal(
    fingerprintObsidianChunkTuples([first, second]),
    fingerprintObsidianChunkTuples([second, first])
  );
  assert.notEqual(
    fingerprintObsidianChunkTuples([first, second]),
    fingerprintObsidianChunkTuples([first, buildTuple({ chunkIndex: 1, textMd5: 'md5-changed' })])
  );
  assert.notEqual(
    fingerprintObsidianChunkTuples([first]),
    fingerprintObsidianChunkTuples([
      buildTuple({ chunkIndex: 0, textMd5: 'md5-a', chunkingVersion: 'obsidian_chunking_v3' }),
    ])
  );
});

void test('Obsidian chunk sync plan rebuilds only drifted, forced, or refresh-all owners', () => {
  const desiredTuplesByVersionId = {
    'version-kept': [buildTuple({ recordVersionId: 'version-kept' })],
    'version-drifted': [
      buildTuple({ recordVersionId: 'version-drifted', textMd5: 'md5-desired' }),
    ],
    'version-new': [buildTuple({ recordVersionId: 'version-new' })],
    'version-empty': [],
  };
  const storedFingerprintByVersionId = {
    'version-kept': fingerprintObsidianChunkTuples([
      buildTuple({ recordVersionId: 'version-kept' }),
    ]),
    'version-drifted': fingerprintObsidianChunkTuples([
      buildTuple({ recordVersionId: 'version-drifted', textMd5: 'md5-stored' }),
    ]),
    'version-stored-only': fingerprintObsidianChunkTuples([
      buildTuple({ recordVersionId: 'version-stored-only' }),
    ]),
  };
  const changed = planObsidianChunkSync({
    ownerVersionIds: [
      'version-kept',
      'version-drifted',
      'version-new',
      'version-empty',
      'version-stored-only',
    ],
    desiredTuplesByVersionId,
    storedFingerprintByVersionId,
    forcedRebuildVersionIds: new Set(['version-new']),
    chunkRefreshMode: 'changed',
  });

  assert.deepEqual(changed.rebuildOwnerVersionIds, [
    'version-drifted',
    'version-new',
    'version-stored-only',
  ]);
  assert.deepEqual(changed.keptOwnerVersionIds, ['version-kept']);

  const all = planObsidianChunkSync({
    ownerVersionIds: ['version-kept', 'version-empty'],
    desiredTuplesByVersionId,
    storedFingerprintByVersionId,
    forcedRebuildVersionIds: new Set(),
    chunkRefreshMode: 'all',
  });

  assert.deepEqual(all.rebuildOwnerVersionIds, ['version-kept']);
  assert.deepEqual(all.keptOwnerVersionIds, []);
});

void test('Obsidian block signatures ignore volatile stat-derived occurredAt drift', () => {
  const noteAtCtime = parseNoteWithStats({
    relativePath: 'Ideas.md',
    rawMarkdown: '- Anchored insight. ^idea-1\n',
    ctimeMs: Date.UTC(2026, 0, 1),
  });
  const noteAtLaterCtime = parseNoteWithStats({
    relativePath: 'Ideas.md',
    rawMarkdown: '- Anchored insight. ^idea-1\n',
    ctimeMs: Date.UTC(2026, 5, 20),
  });

  assert.notEqual(
    noteAtCtime.occurredAt?.toISOString(),
    noteAtLaterCtime.occurredAt?.toISOString()
  );

  const draftsAtCtime = buildDraftsFor(noteAtCtime);
  const draftsAtLaterCtime = buildDraftsFor(noteAtLaterCtime);

  assert.deepEqual(
    draftsAtCtime.map((draft) => draft.contentSignature),
    draftsAtLaterCtime.map((draft) => draft.contentSignature)
  );
});

void test('Obsidian block signatures track stable frontmatter dates', () => {
  const createdA = parseNoteWithStats({
    relativePath: 'Ideas.md',
    rawMarkdown: '---\ncreated: 2026-01-01\n---\n- Anchored insight. ^idea-1\n',
    ctimeMs: Date.UTC(2026, 0, 1),
  });
  const createdB = parseNoteWithStats({
    relativePath: 'Ideas.md',
    rawMarkdown: '---\ncreated: 2026-02-02\n---\n- Anchored insight. ^idea-1\n',
    ctimeMs: Date.UTC(2026, 0, 1),
  });
  const blockSignaturesA = buildDraftsFor(createdA)
    .filter((draft) => draft.recordTypeKey === 'note_block')
    .map((draft) => draft.contentSignature);
  const blockSignaturesB = buildDraftsFor(createdB)
    .filter((draft) => draft.recordTypeKey === 'note_block')
    .map((draft) => draft.contentSignature);

  assert.equal(blockSignaturesA.length, 1);
  assert.notDeepEqual(blockSignaturesA, blockSignaturesB);
});

void test('Obsidian embed-target edits change the embedding page rendered units', () => {
  const buildViews = (targetBody: string) => {
    const host = parseNoteWithStats({
      relativePath: 'Host.md',
      rawMarkdown: 'Intro line.\n\n![[Target]]\n',
      ctimeMs: Date.UTC(2026, 0, 1),
    });
    const target = parseNoteWithStats({
      relativePath: 'Target.md',
      rawMarkdown: targetBody,
      ctimeMs: Date.UTC(2026, 0, 1),
    });
    const notes = [host, target];
    const derivedGraph = deriveObsidianGraph({
      notes,
      attachmentPaths: [],
    });

    return renderObsidianViews({
      notes,
      derivedGraph,
      constraints: {
        maxEmbedDepth: 4,
        maxExpandedNodes: 100,
        maxOutputChars: 10_000,
      },
      includeBlockRenderedViews: false,
      includePageRenderedSections: true,
      includePageOutlineRendered: true,
    });
  };
  const hostSectionText = (views: ReturnType<typeof buildViews>): string =>
    views.pageSections
      .filter((section) => section.pageExternalId === 'Host')
      .map((section) => section.text)
      .join('\n');
  const initial = buildViews('Original embedded content.\n');
  const edited = buildViews('Edited embedded content.\n');

  assert.ok(hostSectionText(initial).includes('Original embedded content.'));
  assert.ok(hostSectionText(edited).includes('Edited embedded content.'));
  assert.notEqual(hostSectionText(initial), hostSectionText(edited));
});

const fixtureVaultPath = resolve(process.cwd(), 'src/tests/fixtures/obsidian-vault');

const parseNoteWithStats = (input: {
  readonly relativePath: string;
  readonly rawMarkdown: string;
  readonly ctimeMs: number;
}): ParsedObsidianNote =>
  parseObsidianMarkdownFile(
    buildMarkdownFile({
      relativePath: input.relativePath,
      rawMarkdown: input.rawMarkdown,
      ctimeMs: input.ctimeMs,
    }),
    'Europe/Helsinki'
  );

const buildDraftsFor = (note: ParsedObsidianNote) =>
  buildObsidianRecordDrafts({
    notes: [note],
    parserVersion: 'obsidian_parser_v4',
    rendererVersion: 'obsidian_renderer_v5',
  });

const buildMarkdownFile = (input: {
  readonly relativePath: string;
  readonly rawMarkdown: string;
  readonly ctimeMs: number;
}): ObsidianReadMarkdownFile => ({
  relativePath: input.relativePath,
  absolutePath: resolve(fixtureVaultPath, input.relativePath),
  rawMarkdown: input.rawMarkdown,
  sha256: `sha256:${input.relativePath}:${String(input.rawMarkdown.length)}`,
  preReadStat: buildFileStat(input.ctimeMs),
  postReadStat: buildFileStat(input.ctimeMs),
  stat: buildFileStat(input.ctimeMs),
});

const buildFileStat = (ctimeMs: number) => ({
  sizeBytes: 0,
  mtimeMs: ctimeMs,
  ctimeMs,
  mode: 0o100644,
});
