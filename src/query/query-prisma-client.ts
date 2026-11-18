import { PrismaClient } from '@prisma/client';

import {
  SOFT_DELETABLE_PRISMA_MODEL_NAMES,
  SoftDeletablePrismaModelName,
  activeCollectionWhere,
  activeMediaAssetWhere,
  activePersonIdentityWhere,
  activePersonWhere,
  activeRawItemWhere,
  activeRecordWhere,
  activeSourceWhere,
} from './soft-delete';

const GUARDED_READ_OPERATIONS = new Set([
  'findFirst',
  'findFirstOrThrow',
  'findMany',
  'count',
  'aggregate',
  'groupBy',
]);

const DISALLOWED_UNIQUE_OPERATIONS = new Set([
  'findUnique',
  'findUniqueOrThrow',
]);

const softDeletableModelNameSet = new Set<SoftDeletablePrismaModelName>(
  SOFT_DELETABLE_PRISMA_MODEL_NAMES,
);

const activeWhereBuilders: Readonly<Record<SoftDeletablePrismaModelName, () => object>> = {
  source: activeSourceWhere,
  person: activePersonWhere,
  personIdentity: activePersonIdentityWhere,
  collection: activeCollectionWhere,
  record: activeRecordWhere,
  mediaAsset: activeMediaAssetWhere,
  rawItem: activeRawItemWhere,
};

const applyActiveWhereScope = (
  args: unknown,
  activeWhere: object,
): unknown => {
  if (args === undefined) {
    return {
      where: activeWhere,
    };
  }

  if (typeof args !== 'object' || args === null || Array.isArray(args)) {
    return args;
  }

  const parsed = args as {
    readonly where?: unknown;
  };

  return {
    ...parsed,
    where:
      parsed.where === undefined
        ? activeWhere
        : {
            AND: [activeWhere, parsed.where],
          },
  };
};

type UnknownCallable = (...args: readonly unknown[]) => unknown;

const asCallable = (value: unknown): UnknownCallable | undefined =>
  typeof value === 'function' ? (value as UnknownCallable) : undefined;

const invokeWithTarget = (
  callable: UnknownCallable,
  target: object,
  args: readonly unknown[],
): unknown => Reflect.apply(callable, target, [...args]);

const createGuardedModelDelegate = (
  modelName: SoftDeletablePrismaModelName,
  delegate: unknown,
): unknown =>
  new Proxy(delegate as object, {
    get(target, prop, receiver) {
      const resolved = Reflect.get(target, prop, receiver) as unknown;
      const callable = asCallable(resolved);

      if (typeof prop !== 'string' || callable === undefined) {
        return resolved;
      }

      if (DISALLOWED_UNIQUE_OPERATIONS.has(prop)) {
        return (): never => {
          throw new Error(
            `Query layer must not call ${modelName}.${prop} on soft-deletable roots. Use active-scoped reads instead.`,
          );
        };
      }

      if (!GUARDED_READ_OPERATIONS.has(prop)) {
        return (...operationArgs: readonly unknown[]): unknown =>
          invokeWithTarget(callable, target, operationArgs);
      }

      return (...operationArgs: readonly unknown[]): unknown => {
        const [firstArg, ...restArgs] = operationArgs;
        const scopedArg = applyActiveWhereScope(firstArg, activeWhereBuilders[modelName]());

        return invokeWithTarget(callable, target, [scopedArg, ...restArgs]);
      };
    },
  });

export const createQueryPrismaClient = (prisma: PrismaClient): PrismaClient => {
  return new Proxy(prisma as object, {
    get(target, prop, receiver) {
      const resolved = Reflect.get(target, prop, receiver) as unknown;
      const callable = asCallable(resolved);

      if (typeof prop === 'string' && softDeletableModelNameSet.has(prop as SoftDeletablePrismaModelName)) {
        return createGuardedModelDelegate(
          prop as SoftDeletablePrismaModelName,
          resolved,
        );
      }

      return callable === undefined
        ? resolved
        : (...args: readonly unknown[]): unknown => invokeWithTarget(callable, target, args);
    },
  }) as PrismaClient;
};
