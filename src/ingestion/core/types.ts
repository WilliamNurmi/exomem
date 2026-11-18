import { PrismaClient } from '@prisma/client';

export interface IngestionOptions {
  readonly inputPath: string;
  readonly importLabel?: string;
  readonly dryRun: boolean;
}

export interface IngestionRunContext {
  readonly prisma: PrismaClient;
  readonly sourceId: string;
  readonly importBatchId: string;
  readonly ingestionRunId: string;
  readonly options: IngestionOptions;
}

export interface IngestionRunResult {
  readonly metrics: Record<string, unknown>;
}

export interface SourceIngestor<TConfig extends object> {
  readonly sourceKey: string;
  readonly sourceName: string;
  readonly sourceCategoryKey: string;
  readonly sourceDescription: string;
  readonly ingesterKey: string;
  readonly ingesterVersion: string;
  readonly run: (
    context: IngestionRunContext,
    config: TConfig,
  ) => Promise<IngestionRunResult>;
}
