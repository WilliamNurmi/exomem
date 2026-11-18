import { PrismaClient } from '@prisma/client';

import { VectorizationService } from '../ingestion/vectorization';

import { createAssetService } from './asset-service';
import { createCapabilitiesService } from './capabilities-service';
import { createExpandService } from './expand-service';
import { createGetService } from './get-service';
import { createListCollectionsService } from './list-collections-service';
import { createListRecordsService } from './list-records-service';
import { createQueryPrismaClient } from './query-prisma-client';
import { createResolvePersonService } from './resolve-person-service';
import {
  createSearchService,
  createSearchVectorizationServiceFromEnv,
} from './search-service';
import { ExomemQueryServices } from './types';

export interface ExomemQueryServiceFactoryInput {
  readonly prisma: PrismaClient;
  readonly serverVersion: string;
  readonly vectorizationService?: VectorizationService;
}

export const createExomemQueryServices = (
  input: ExomemQueryServiceFactoryInput,
): ExomemQueryServices => {
  const vectorizationService =
    input.vectorizationService ?? createSearchVectorizationServiceFromEnv();
  const queryPrisma = createQueryPrismaClient(input.prisma);

  return {
    capabilities: createCapabilitiesService({
      prisma: queryPrisma,
      serverVersion: input.serverVersion,
    }),
    search: createSearchService({
      prisma: queryPrisma,
      vectorizationService,
    }),
    get: createGetService({
      prisma: queryPrisma,
    }),
    expand: createExpandService({
      prisma: queryPrisma,
    }),
    listCollections: createListCollectionsService({
      prisma: queryPrisma,
    }),
    listRecords: createListRecordsService({
      prisma: queryPrisma,
    }),
    resolvePerson: createResolvePersonService({
      prisma: queryPrisma,
    }),
    readAsset: createAssetService({
      prisma: queryPrisma,
    }),
  };
};
