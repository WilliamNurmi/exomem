import { join } from 'node:path';

import {
  formatParameterDefaultValue,
  getTargetParameterDefinitionMap,
  ParameterDefinition,
  ParameterScalarValue,
} from '../config/parameter-registry';
import { defaultEmbeddingModelName } from '../config/shared-parameters';
import {
  DEFAULT_EMBEDDING_POLICY,
  VectorizationBackendConfig,
  VECTORIZATION_VERSION,
} from '../ingestion/vectorization';
import { resolveEmbeddingDimensions } from '../ingestion/vectorization/model-dimensions';

export const formatParameterHelpLine = (definition: ParameterDefinition): string => {
  const cliFlag = definition.cliFlag;

  if (cliFlag === undefined) {
    return '';
  }

  const flagText = `--${cliFlag}${formatCliFlagValueHint(definition)}`.padEnd(36, ' ');
  const formattedDefaultValue = formatParameterDefaultValue(definition);
  const defaultText =
    formattedDefaultValue.length === 0
      ? ''
      : ` (default: ${formattedDefaultValue})`;
  const noteText =
    definition.notes === undefined
      ? ''
      : `\n                                       Note: ${definition.notes}`;

  return `  ${flagText} ${definition.description}${defaultText}${noteText}`;
};

const formatCliFlagValueHint = (definition: ParameterDefinition): string => {
  if (definition.type === 'boolean') {
    return '[=true|false]';
  }

  if (definition.type === 'number') {
    return '=<number>';
  }

  if (definition.type === 'enum') {
    return `=<${(definition.enumValues ?? []).join('|')}>`;
  }

  return '=<value>';
};

const expressionDefault = (expression: string | undefined): string | undefined => {
  if (expression === undefined) return undefined;
  const match = /^\$([A-Z0-9_]+)(?:\/(.*))?$/u.exec(expression);
  if (match === null) return expression;

  const [, name, suffix = ''] = match;
  const base = process.env[name];
  return base === undefined || suffix === '' ? base : join(base, suffix);
};

const requireValue = <T>(value: T | undefined, key: string): T => {
  if (value === undefined) throw new Error(`Missing required ingestion parameter "${key}".`);
  return value;
};

export const createIngestParameterReader = (targetKey: string, args: ReadonlyMap<string, string | boolean>) => {
  const definitions = getTargetParameterDefinitionMap(targetKey);
  const definitionFor = (key: string): ParameterDefinition => requireValue(definitions[key], key);
  const flags = new Set(Object.values(definitions).map((definition) => definition?.cliFlag));
  const unknownFlag = [...args.keys()].find((flag) => flag !== 'help' && !flags.has(flag));
  if (unknownFlag !== undefined) {
    throw new Error(`Unknown option --${unknownFlag}. Run with --help to see the supported options.`);
  }

  const valueFor = (key: string, fallback?: string): ParameterScalarValue | undefined => {
    const definition = definitionFor(key);
    const cli = definition.cliFlag === undefined ? undefined : args.get(definition.cliFlag);
    if (cli === true && definition.type !== 'boolean') {
      throw new Error(`--${definition.cliFlag} requires a value. Use --${definition.cliFlag}=<value>.`);
    }
    const env = definition.envVars?.map((name) => process.env[name])
      .find((value) => value !== undefined && value.trim().length > 0);
    return cli ?? env ?? expressionDefault(definition.defaultExpression) ?? fallback ?? definition.default;
  };

  const optionalString = (key: string, fallback?: string): string | undefined => {
    const value = valueFor(key, fallback);
    if (value === undefined || typeof value === 'string') return value;
    throw new Error(`Expected a string for "${key}".`);
  };
  const string = (key: string, fallback?: string): string => requireValue(optionalString(key, fallback), key);

  const optionalNumber = (key: string): number | undefined => {
    const value = valueFor(key);
    if (value === undefined) return undefined;
    const parsed = Number(value);
    if (typeof value === 'boolean' || !Number.isFinite(parsed)) throw new Error(`Expected a number for "${key}".`);
    return parsed;
  };

  const boolean = (key: string): boolean => {
    const value = String(requireValue(valueFor(key), key)).trim().toLowerCase();
    if (value === 'true') return true;
    if (value === 'false') return false;
    throw new Error(`Expected true or false for "${key}".`);
  };

  const enumValue = (key: string): string => {
    const value = string(key);
    const allowed = definitionFor(key).enumValues ?? [];
    if (!allowed.includes(value)) throw new Error(`Invalid "${key}". Choose one of ${allowed.join(', ')}.`);
    return value;
  };

  return {
    string,
    optionalString,
    number: (key: string) => requireValue(optionalNumber(key), key),
    optionalNumber,
    boolean,
    enumValue,
  };
};

export const readIngestVectorization = (read: ReturnType<typeof createIngestParameterReader>) => {
  const backendType = read.enumValue('embeddingBackendType');
  if (backendType !== 'deterministic' && backendType !== 'openai_compatible') {
    throw new Error(`Unsupported embedding backend: ${backendType}.`);
  }

  const modelKey = read.string('embeddingModelName', defaultEmbeddingModelName(backendType));
  const backend: VectorizationBackendConfig = {
    backendType,
    modelKey,
    dimensions: resolveEmbeddingDimensions({
      embeddingBackendType: backendType,
      embeddingModelName: modelKey,
      embeddingDimensionsOverride: read.optionalNumber('embeddingDimensions'),
    }),
    endpoint: backendType === 'openai_compatible' ? read.string('embeddingEndpoint') : undefined,
    apiKey: read.optionalString('openAiApiKey'),
    organization: read.optionalString('openAiOrgId'),
    batchSize: read.number('embeddingBatchSize'),
    concurrency: read.number('embeddingConcurrency'),
    ...DEFAULT_EMBEDDING_POLICY,
  };
  return { vectorizationVersion: VECTORIZATION_VERSION, backend };
};
