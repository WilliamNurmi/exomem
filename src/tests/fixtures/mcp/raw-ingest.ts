import { execFile } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';

import { PrismaClient } from '@prisma/client';

import {
  createMessengerChunkLayers,
  MESSENGER_WINDOW_PROFILES,
} from '../../../ingestion/chunking';
import { runIngestion } from '../../../ingestion/core/run-ingestion';
import {
  FacebookMessengerIngestionConfig,
  facebookMessengerIngestor,
} from '../../../ingestion/facebook-messenger/ingester';
import { createRoamChunkLayers } from '../../../ingestion/roam/layers';
import {
  RoamIngestionConfig,
} from '../../../ingestion/roam/types';
import { roamIngestor } from '../../../ingestion/roam/ingester';
import { assertScratchDatabase } from '../../support/scratch-database';

export interface RawMcpFixtureIngestionResult {
  readonly messengerMetrics: Readonly<Record<string, unknown>>;
  readonly roamMetrics: Readonly<Record<string, unknown>>;
}

const ROOT_MESSENGER_REQUIRED_FILES = [
  'your_facebook_activity/messages/messaging_settings.json',
  'your_facebook_activity/messages/your_chat_settings_on_web.json',
  'your_facebook_activity/messages/information_about_your_devices.json',
  'your_facebook_activity/messages/secret_conversations.json',
] as const;

const MESSENGER_MESSAGE_FILES = [
  {
    fixtureRelativePath: 'messenger-export/inbox/fake_dm_thread/message_1.json',
    archiveRelativePath: 'your_facebook_activity/messages/inbox/fake_dm_thread/message_1.json',
  },
  {
    fixtureRelativePath: 'messenger-export/inbox/fake_group_thread/message_1.json',
    archiveRelativePath: 'your_facebook_activity/messages/inbox/fake_group_thread/message_1.json',
  },
  {
    fixtureRelativePath: 'messenger-export/e2ee_cutover/fake_e2ee_thread/message_1.json',
    archiveRelativePath:
      'your_facebook_activity/messages/e2ee_cutover/fake_e2ee_thread/message_1.json',
  },
] as const;

const executeFile = promisify(execFile);

export const ingestRawMcpFixtures = async (
  prisma: PrismaClient,
): Promise<RawMcpFixtureIngestionResult> => {
  await assertScratchDatabase(prisma);

  const fixturesRoot = resolve(process.cwd(), 'src/tests/fixtures/mcp');
  const temporaryDirectory = await mkdtemp(join(tmpdir(), 'exomem-mcp-fixture-'));

  try {
    const messengerArchivePath = await createMessengerFixtureArchive({
      fixturesRoot,
      temporaryDirectory,
    });
    const messengerMetrics = await ingestMessengerFixture({
      prisma,
      temporaryDirectory,
      messengerArchivePath,
    });
    const roamMetrics = await ingestRoamFixture({
      prisma,
      fixturesRoot,
    });

    return {
      messengerMetrics,
      roamMetrics,
    };
  } finally {
    await rm(temporaryDirectory, {
      recursive: true,
      force: true,
    });
  }
};

const createMessengerFixtureArchive = async (input: {
  readonly fixturesRoot: string;
  readonly temporaryDirectory: string;
}): Promise<string> => {
  const stagingDirectory = join(input.temporaryDirectory, 'messenger-staging');
  const archiveDirectory = join(input.temporaryDirectory, 'messenger-archive');
  const archivePath = join(archiveDirectory, 'messenger_fixture.zip');

  await mkdir(stagingDirectory, { recursive: true });
  await mkdir(archiveDirectory, { recursive: true });

  await Promise.all(
    ROOT_MESSENGER_REQUIRED_FILES.map((relativePath) =>
      writeTextFileWithParents(join(stagingDirectory, relativePath), '{}\n'),
    ),
  );

  await Promise.all(
    MESSENGER_MESSAGE_FILES.map((file) =>
      copyFileWithParents(
        join(input.fixturesRoot, file.fixtureRelativePath),
        join(stagingDirectory, file.archiveRelativePath),
      ),
    ),
  );

  await writeTextFileWithParents(
    join(stagingDirectory, 'your_facebook_activity/messages/photos/fake-photo.jpg'),
    'fixture-photo',
  );

  await executeFile('zip', ['-qr', archivePath, 'your_facebook_activity'], {
    cwd: stagingDirectory,
  });

  return archivePath;
};

const ingestMessengerFixture = async (input: {
  readonly prisma: PrismaClient;
  readonly temporaryDirectory: string;
  readonly messengerArchivePath: string;
}): Promise<Readonly<Record<string, unknown>>> => {
  const config: FacebookMessengerIngestionConfig = {
    sourceDirectoryPath: input.temporaryDirectory,
    messengerMetadataArchivePath: input.messengerArchivePath,
    primaryUserName: 'Winnie',
    batchSize: 25,
    chunking: {
      chunkingVersion: 'mcp_fixture_v1',
      layers: createMessengerChunkLayers(),
    },
    chunkRefreshMode: 'changed',
    vectorization: {
      vectorizationVersion: 'mcp_fixture_v1',
      backend: {
        backendType: 'deterministic',
        modelKey: 'mcp_fixture_embeddings_v1',
        dimensions: 8,
        normalizeVectors: true,
        batchSize: 32,
        concurrency: 1,
        retryMaxAttempts: 1,
        retryBaseDelayMs: 0,
      },
    },
    profile: false,
  };
  const result = await runIngestion(input.prisma, facebookMessengerIngestor, config, {
    inputPath: input.messengerArchivePath,
    importLabel: 'mcp_fixture_messenger',
    dryRun: false,
  });

  return result.metrics;
};

const ingestRoamFixture = async (input: {
  readonly prisma: PrismaClient;
  readonly fixturesRoot: string;
}): Promise<Readonly<Record<string, unknown>>> => {
  const exportFilePath = join(input.fixturesRoot, 'roam-export/graph.json');
  const config: RoamIngestionConfig = {
    sourceDirectoryPath: join(input.fixturesRoot, 'roam-export'),
    exportFilePath,
    batchSize: 25,
    parserVersion: 'mcp_fixture_v1',
    rendererVersion: 'mcp_fixture_v1',
    chunking: {
      chunkingVersion: 'mcp_fixture_v1',
      layers: createRoamChunkLayers(undefined, MESSENGER_WINDOW_PROFILES),
      forceRenderAllBlocks: false,
      maxEmbedDepth: 6,
      maxExpandedNodes: 2_000,
      maxOutputChars: 100_000,
    },
    chunkRefreshMode: 'changed',
    vectorization: {
      vectorizationVersion: 'mcp_fixture_v1',
      backend: {
        backendType: 'deterministic',
        modelKey: 'mcp_fixture_embeddings_v1',
        dimensions: 8,
        normalizeVectors: true,
        batchSize: 32,
        concurrency: 1,
        retryMaxAttempts: 1,
        retryBaseDelayMs: 0,
      },
    },
    profile: false,
  };
  const result = await runIngestion(input.prisma, roamIngestor, config, {
    inputPath: exportFilePath,
    importLabel: 'mcp_fixture_roam',
    dryRun: false,
  });

  return result.metrics;
};

const copyFileWithParents = async (
  sourcePath: string,
  destinationPath: string,
): Promise<void> => {
  await mkdir(dirname(destinationPath), { recursive: true });
  await copyFile(sourcePath, destinationPath);
};

const writeTextFileWithParents = async (
  destinationPath: string,
  contents: string,
): Promise<void> => {
  await mkdir(dirname(destinationPath), { recursive: true });
  await writeFile(destinationPath, contents, 'utf8');
};
