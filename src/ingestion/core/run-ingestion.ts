import { PipelineStatus, Prisma, PrismaClient } from '@prisma/client';
import { spawnSync } from 'node:child_process';

import {
  IngestionOptions,
  IngestionRunResult,
  SourceIngestor,
} from './types';

// Dry runs record SUCCEEDED batches/runs with full metrics; without a loud
// marker they are indistinguishable from real ingests in any listing.
const DRY_RUN_IMPORT_LABEL = '[dry-run]';

type IngestionProvenanceV1 = {
  readonly version: 1;
  readonly capturedAt: string;
  readonly git: {
    readonly headSha: string | null;
    readonly shortSha: string | null;
    readonly branch: string | null;
    readonly dirty: boolean;
  };
  readonly runtime: {
    readonly nodeVersion: string;
    readonly platform: string;
    readonly arch: string;
  };
  readonly experimentRun: {
    readonly experimentKey: string | null;
    readonly runId: string | null;
    readonly runUid: string | null;
  };
};

export const runIngestion = async <TConfig extends object>(
  prisma: PrismaClient,
  ingestor: SourceIngestor<TConfig>,
  config: TConfig,
  options: IngestionOptions,
): Promise<IngestionRunResult> => {
  const source = await prisma.source.upsert({
    where: { key: ingestor.sourceKey },
    update: {
      name: ingestor.sourceName,
      categoryKey: ingestor.sourceCategoryKey,
      description: ingestor.sourceDescription,
      deletedAt: null,
    },
    create: {
      key: ingestor.sourceKey,
      name: ingestor.sourceName,
      categoryKey: ingestor.sourceCategoryKey,
      description: ingestor.sourceDescription,
    },
  });

  const provenance = captureIngestionProvenance();

  const importBatch = await prisma.importBatch.create({
    data: {
      sourceId: source.id,
      status: PipelineStatus.RUNNING,
      importLabel: resolveImportLabel(options),
      inputPath: options.inputPath,
      startedAt: new Date(),
      metadata: {
        dryRun: options.dryRun,
        provenance,
      } as Prisma.InputJsonValue,
    },
  });

  const ingestionRun = await prisma.ingestionRun.create({
    data: {
      importBatchId: importBatch.id,
      ingesterKey: ingestor.ingesterKey,
      ingesterVersion: ingestor.ingesterVersion,
      status: PipelineStatus.RUNNING,
      startedAt: new Date(),
      config: config as Prisma.InputJsonValue,
    },
  });

  try {
    const result = await ingestor.run(
      {
        prisma,
        sourceId: source.id,
        importBatchId: importBatch.id,
        ingestionRunId: ingestionRun.id,
        options,
      },
      config,
    );

    if (options.dryRun) {
      await prisma.ingestionRun.update({
        where: { id: ingestionRun.id },
        data: {
          status: PipelineStatus.SUCCEEDED,
          completedAt: new Date(),
          metrics: {
            dryRun: true,
            ...result.metrics,
          } as Prisma.InputJsonValue,
        },
      });

      await prisma.importBatch.update({
        where: { id: importBatch.id },
        data: {
          status: PipelineStatus.SUCCEEDED,
          completedAt: new Date(),
          metadata: {
            dryRun: true,
            provenance,
            dryRunMetrics: result.metrics,
          } as Prisma.InputJsonValue,
        },
      });

      return result;
    }

    await prisma.ingestionRun.update({
      where: { id: ingestionRun.id },
      data: {
        status: PipelineStatus.SUCCEEDED,
        completedAt: new Date(),
        metrics: result.metrics as Prisma.InputJsonValue,
      },
    });

    await prisma.importBatch.update({
      where: { id: importBatch.id },
      data: {
        status: PipelineStatus.SUCCEEDED,
        completedAt: new Date(),
      },
    });

    return result;
  } catch (error) {
    const errorMessage = errorToMessage(error);

    await prisma.ingestionRun.update({
      where: { id: ingestionRun.id },
      data: {
        status: PipelineStatus.FAILED,
        completedAt: new Date(),
        errorMessage,
        ...(options.dryRun
          ? {
              metrics: {
                dryRun: true,
              } as Prisma.InputJsonValue,
            }
          : {}),
      },
    });

    await prisma.importBatch.update({
      where: { id: importBatch.id },
      data: {
        status: PipelineStatus.FAILED,
        completedAt: new Date(),
        metadata: {
          dryRun: options.dryRun,
          provenance,
          failureMessage: errorMessage,
        } as Prisma.InputJsonValue,
      },
    });

    throw error;
  }
};

const resolveImportLabel = (options: IngestionOptions): string | undefined => {
  if (!options.dryRun) {
    return options.importLabel;
  }

  return options.importLabel === undefined
    ? DRY_RUN_IMPORT_LABEL
    : `${DRY_RUN_IMPORT_LABEL} ${options.importLabel}`;
};

const captureIngestionProvenance = (): IngestionProvenanceV1 => {
  const git = readGitInfo();

  return {
    version: 1,
    capturedAt: new Date().toISOString(),
    git,
    runtime: {
      nodeVersion: process.version,
      platform: process.platform,
      arch: process.arch,
    },
    experimentRun: {
      experimentKey: process.env.EXOMEM_EXPERIMENT_KEY ?? null,
      runId: process.env.EXOMEM_RUN_ID ?? null,
      runUid: process.env.EXOMEM_RUN_UID ?? null,
    },
  };
};

const readGitInfo = (): IngestionProvenanceV1['git'] => {
  const headSha = runOptional('git', ['rev-parse', 'HEAD']);
  const shortSha = runOptional('git', ['rev-parse', '--short', 'HEAD']);
  const branchRaw = runOptional('git', ['rev-parse', '--abbrev-ref', 'HEAD']);
  const branch = branchRaw === 'HEAD' ? null : branchRaw;
  const statusPorcelain = runOptional('git', ['status', '--porcelain']);
  const dirty = statusPorcelain !== null && statusPorcelain.trim().length > 0;

  return {
    headSha,
    shortSha,
    branch,
    dirty,
  };
};

const runOptional = (command: string, args: readonly string[]): string | null => {
  const result = spawnSync(command, args, {
    cwd: process.cwd(),
    encoding: 'utf8',
  });

  if (result.status !== 0 || result.error) {
    return null;
  }

  const trimmed = result.stdout.toString().trim();
  return trimmed.length === 0 ? '' : trimmed;
};

const errorToMessage = (error: unknown): string => {
  if (error instanceof Error) {
    return error.message;
  }

  return String(error);
};
