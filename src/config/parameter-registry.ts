import { readFileSync } from 'fs';
import { resolve } from 'path';

import { discoverExtensions } from '../extensions/manifest';


export type ParameterValueType = 'string' | 'number' | 'boolean' | 'enum';
export type ParameterScalarValue = string | number | boolean;

export interface ParameterDefinition {
  readonly key: string;
  readonly cliFlag?: string;
  readonly type: ParameterValueType;
  readonly envVars?: readonly string[];
  readonly default?: ParameterScalarValue;
  readonly defaultExpression?: string;
  readonly enumValues?: readonly string[];
  readonly description: string;
  readonly helpDefault?: string;
  readonly secret?: boolean;
  readonly required?: boolean;
  readonly testOnly?: boolean;
  readonly notes?: string;
}

export interface ParameterTargetDefinition {
  readonly name: string;
  readonly description: string;
  readonly parameters: readonly ParameterDefinition[];
}

export interface ParameterRegistry {
  readonly version: number;
  readonly sharedParameters: Readonly<Partial<Record<string, ParameterDefinition>>>;
  readonly targets: Readonly<Partial<Record<string, ParameterTargetDefinition>>>;
}

type ParameterDefinitionMap = Readonly<Partial<Record<string, ParameterDefinition>>>;

const PARAMETER_REGISTRY_PATH = resolve(
  __dirname,
  '../../config/parameter-registry.json',
);

type ParameterTargetMap = Readonly<Partial<Record<string, ParameterTargetDefinition>>>;

const parameterRegistryCache: {
  publicValue?: ParameterRegistry;
  value?: ParameterRegistry;
} = {};

// The checked-in registry only. Generated public artifacts (docs/configuration.md,
// .env.example) are built from this, so they never describe private extensions.
export const getPublicParameterRegistry = (): ParameterRegistry => {
  if (parameterRegistryCache.publicValue !== undefined) {
    return parameterRegistryCache.publicValue;
  }

  const rawRegistry = JSON.parse(
    readFileSync(PARAMETER_REGISTRY_PATH, 'utf8'),
  ) as unknown;
  const parsedRegistry = parseParameterRegistry(rawRegistry);

  parameterRegistryCache.publicValue = parsedRegistry;

  return parsedRegistry;
};

// The checked-in registry plus the parameter targets that private extensions on
// this machine contribute (docs/extensions.md).
export const getParameterRegistry = (): ParameterRegistry => {
  if (parameterRegistryCache.value !== undefined) {
    return parameterRegistryCache.value;
  }

  const mergedRegistry = mergeExtensionParameterTargets(
    getPublicParameterRegistry(),
    discoverExtensions().flatMap((extension) =>
      extension.parametersPath === null ? [] : [extension.parametersPath],
    ),
  );

  parameterRegistryCache.value = mergedRegistry;

  return mergedRegistry;
};

export const mergeExtensionParameterTargets = (
  registry: ParameterRegistry,
  parametersPaths: readonly string[],
): ParameterRegistry => ({
  ...registry,
  targets: parametersPaths.reduce<ParameterTargetMap>(
    (targets, parametersPath) => ({
      ...targets,
      ...readExtensionTargets({
        parametersPath,
        existingTargets: targets,
        sharedParameters: registry.sharedParameters,
      }),
    }),
    registry.targets,
  ),
});

// An extension's parameters.json holds `{ "targets": { ... } }` in the registry's own
// target format; targets may reference the public shared parameters.
const readExtensionTargets = (input: {
  readonly parametersPath: string;
  readonly existingTargets: ParameterTargetMap;
  readonly sharedParameters: ParameterDefinitionMap;
}): ParameterTargetMap => {
  const rawParameters = JSON.parse(readFileSync(input.parametersPath, 'utf8')) as unknown;

  if (!isRecord(rawParameters) || !isRecord(rawParameters.targets)) {
    throw new Error(`${input.parametersPath} must be an object with a "targets" object.`);
  }

  return Object.entries(rawParameters.targets).reduce<ParameterTargetMap>((targets, [targetKey, rawTarget]) => {
    if (input.existingTargets[targetKey] !== undefined || targets[targetKey] !== undefined) {
      throw new Error(`${input.parametersPath} redefines parameter target "${targetKey}".`);
    }

    return {
      ...targets,
      [targetKey]: parseTargetDefinition(targetKey, rawTarget, input.sharedParameters),
    };
  }, {});
};

export const getTargetParameterRegistry = (
  targetKey: string,
): ParameterTargetDefinition => {
  const registry = getParameterRegistry();
  const target = registry.targets[targetKey];

  if (target === undefined) {
    throw new Error(
      `Unknown parameter target "${targetKey}" in ${PARAMETER_REGISTRY_PATH}.`,
    );
  }

  return target;
};

export const getTargetParameterDefinitionMap = (
  targetKey: string,
): Readonly<Partial<Record<string, ParameterDefinition>>> =>
  getTargetParameterRegistry(targetKey).parameters.reduce<
    Readonly<Partial<Record<string, ParameterDefinition>>>
  >((accumulator, definition) => ({
    ...accumulator,
    [definition.key]: definition,
  }), {});

export const getSharedParameterDefinition = (
  sharedParameterKey: string,
): ParameterDefinition => {
  const registry = getPublicParameterRegistry();
  const definition = registry.sharedParameters[sharedParameterKey];

  if (definition === undefined) {
    throw new Error(
      `Unknown shared parameter "${sharedParameterKey}" in ${PARAMETER_REGISTRY_PATH}.`,
    );
  }

  return definition;
};

const parseParameterRegistry = (value: unknown): ParameterRegistry => {
  if (!isRecord(value)) {
    throw new Error('Parameter registry root must be an object.');
  }

  const version = value.version;
  const sharedParameters = parseSharedParameterDefinitions(value.sharedParameters);
  const targets = value.targets;

  if (typeof version !== 'number' || !Number.isInteger(version) || version <= 0) {
    throw new Error('Parameter registry version must be a positive integer.');
  }

  if (!isRecord(targets)) {
    throw new Error('Parameter registry targets must be an object.');
  }

  const parsedTargets = Object.entries(targets).reduce<
    Readonly<Partial<Record<string, ParameterTargetDefinition>>>
  >((accumulator, [targetKey, rawTarget]) => ({
    ...accumulator,
    [targetKey]: parseTargetDefinition(targetKey, rawTarget, sharedParameters),
  }), {});

  return {
    version,
    sharedParameters,
    targets: parsedTargets,
  };
};

const parseTargetDefinition = (
  targetKey: string,
  value: unknown,
  sharedParameters: ParameterDefinitionMap,
): ParameterTargetDefinition => {
  if (!isRecord(value)) {
    throw new Error(`Target "${targetKey}" must be an object.`);
  }

  const name = value.name;
  const description = value.description;
  const rawParameters = value.parameters;

  if (typeof name !== 'string' || name.trim().length === 0) {
    throw new Error(`Target "${targetKey}" must define a non-empty name.`);
  }

  if (typeof description !== 'string' || description.trim().length === 0) {
    throw new Error(`Target "${targetKey}" must define a non-empty description.`);
  }

  if (!Array.isArray(rawParameters)) {
    throw new Error(`Target "${targetKey}" parameters must be an array.`);
  }

  const parsedParameters = rawParameters.map((item, index) =>
    parseTargetParameterDefinition(targetKey, index, item, sharedParameters),
  );
  validateTargetParameterUniqueness(targetKey, parsedParameters);

  return {
    name,
    description,
    parameters: parsedParameters,
  };
};

const parseSharedParameterDefinitions = (
  value: unknown,
): ParameterDefinitionMap => {
  if (value === undefined) {
    return {};
  }

  if (!isRecord(value)) {
    throw new Error('Parameter registry sharedParameters must be an object.');
  }

  return Object.entries(value).reduce<ParameterDefinitionMap>(
    (accumulator, [sharedKey, rawSharedDefinition], index) => ({
      ...accumulator,
      [sharedKey]: parseParameterDefinition('sharedParameters', index, {
        ...(isRecord(rawSharedDefinition) ? rawSharedDefinition : {}),
        key: sharedKey,
      }),
    }),
    {},
  );
};

const parseTargetParameterDefinition = (
  targetKey: string,
  index: number,
  value: unknown,
  sharedParameters: ParameterDefinitionMap,
): ParameterDefinition => {
  if (!isRecord(value)) {
    throw new Error(
      `Target "${targetKey}" parameter at index ${index} must be an object.`,
    );
  }

  const sharedParameterKeyRaw = value.shared;

  if (sharedParameterKeyRaw === undefined) {
    return parseParameterDefinition(targetKey, index, value);
  }

  if (typeof sharedParameterKeyRaw !== 'string' || sharedParameterKeyRaw.trim().length === 0) {
    throw new Error(
      `Target "${targetKey}" parameter at index ${index} has invalid shared reference.`,
    );
  }

  const sharedDefinition = sharedParameters[sharedParameterKeyRaw];

  if (sharedDefinition === undefined) {
    throw new Error(
      `Target "${targetKey}" parameter at index ${index} references unknown shared parameter "${sharedParameterKeyRaw}".`,
    );
  }

  if (value.key !== undefined) {
    throw new Error(
      `Target "${targetKey}" parameter at index ${index} may not define key when shared is set.`,
    );
  }

  const overrideEntries = Object.entries(value).reduce<Record<string, unknown>>(
    (accumulator, [field, fieldValue]) =>
      field === 'shared'
        ? accumulator
        : {
            ...accumulator,
            [field]: fieldValue,
          },
    {},
  );

  return parseParameterDefinition(targetKey, index, {
    ...sharedDefinition,
    ...overrideEntries,
    key: sharedDefinition.key,
  });
};

const parseParameterDefinition = (
  targetKey: string,
  index: number,
  value: unknown,
): ParameterDefinition => {
  if (!isRecord(value)) {
    throw new Error(
      `Target "${targetKey}" parameter at index ${index} must be an object.`,
    );
  }

  const key = requireNonEmptyString(value.key, targetKey, index, 'key');
  const type = parseParameterType(value.type, targetKey, index);
  const description = requireNonEmptyString(
    value.description,
    targetKey,
    index,
    'description',
  );

  const cliFlag = parseOptionalString(value.cliFlag, targetKey, index, 'cliFlag');
  const envVars = parseOptionalStringArray(value.envVars, targetKey, index, 'envVars');
  const defaultValue = parseOptionalScalar(value.default, targetKey, index, 'default');
  const defaultExpression = parseOptionalString(
    value.defaultExpression,
    targetKey,
    index,
    'defaultExpression',
  );
  const enumValues = parseOptionalStringArray(
    value.enumValues,
    targetKey,
    index,
    'enumValues',
  );
  const helpDefault = parseOptionalString(
    value.helpDefault,
    targetKey,
    index,
    'helpDefault',
  );
  const notes = parseOptionalString(value.notes, targetKey, index, 'notes');
  const secret = parseOptionalBoolean(value.secret, targetKey, index, 'secret');
  const required = parseOptionalBoolean(value.required, targetKey, index, 'required');
  const testOnly = parseOptionalBoolean(value.testOnly, targetKey, index, 'testOnly');

  validateDefaultCompatibility(
    targetKey,
    index,
    key,
    type,
    defaultValue,
    enumValues,
  );

  return {
    key,
    type,
    description,
    cliFlag,
    envVars,
    default: defaultValue,
    defaultExpression,
    enumValues,
    helpDefault,
    notes,
    secret,
    required,
    testOnly,
  };
};

const validateTargetParameterUniqueness = (
  targetKey: string,
  parameters: readonly ParameterDefinition[],
): void => {
  const keyCounts = parameters.reduce<Record<string, number>>(
    (accumulator, parameter) => ({
      ...accumulator,
      [parameter.key]: (accumulator[parameter.key] ?? 0) + 1,
    }),
    {},
  );
  const duplicateKeys = Object.entries(keyCounts)
    .filter(([, count]) => count > 1)
    .map(([key]) => key);

  if (duplicateKeys.length > 0) {
    throw new Error(
      `Target "${targetKey}" has duplicate parameter keys: ${duplicateKeys.join(', ')}.`,
    );
  }

  const cliFlagCounts = parameters
    .filter((parameter) => parameter.cliFlag !== undefined)
    .reduce<Record<string, number>>(
      (accumulator, parameter) => ({
        ...accumulator,
        [parameter.cliFlag as string]:
          (accumulator[parameter.cliFlag as string] ?? 0) + 1,
      }),
      {},
    );
  const duplicateCliFlags = Object.entries(cliFlagCounts)
    .filter(([, count]) => count > 1)
    .map(([key]) => key);

  if (duplicateCliFlags.length > 0) {
    throw new Error(
      `Target "${targetKey}" has duplicate cliFlag values: ${duplicateCliFlags.join(', ')}.`,
    );
  }
};

const validateDefaultCompatibility = (
  targetKey: string,
  index: number,
  key: string,
  type: ParameterValueType,
  defaultValue: ParameterScalarValue | undefined,
  enumValues: readonly string[] | undefined,
): void => {
  if (type === 'enum') {
    if (enumValues === undefined || enumValues.length === 0) {
      throw new Error(
        `Target "${targetKey}" parameter "${key}" at index ${index} must define non-empty enumValues.`,
      );
    }
  }

  if (defaultValue !== undefined) {
    validateValueType(targetKey, index, key, type, defaultValue, enumValues);
  }
};

const validateValueType = (
  targetKey: string,
  index: number,
  key: string,
  type: ParameterValueType,
  value: ParameterScalarValue,
  enumValues: readonly string[] | undefined,
): void => {
  if (type === 'string' && typeof value !== 'string') {
    throw new Error(
      `Target "${targetKey}" parameter "${key}" at index ${index} expects string defaults.`,
    );
  }

  if (type === 'number' && typeof value !== 'number') {
    throw new Error(
      `Target "${targetKey}" parameter "${key}" at index ${index} expects numeric defaults.`,
    );
  }

  if (type === 'boolean' && typeof value !== 'boolean') {
    throw new Error(
      `Target "${targetKey}" parameter "${key}" at index ${index} expects boolean defaults.`,
    );
  }

  if (type === 'enum') {
    if (typeof value !== 'string') {
      throw new Error(
        `Target "${targetKey}" parameter "${key}" at index ${index} expects string enum defaults.`,
      );
    }

    if (!(enumValues ?? []).includes(value)) {
      throw new Error(
        `Target "${targetKey}" parameter "${key}" at index ${index} has enum default "${value}" outside allowed values.`,
      );
    }
  }
};

const parseParameterType = (
  value: unknown,
  targetKey: string,
  index: number,
): ParameterValueType => {
  if (
    value === 'string' ||
    value === 'number' ||
    value === 'boolean' ||
    value === 'enum'
  ) {
    return value;
  }

  throw new Error(
    `Target "${targetKey}" parameter at index ${index} has invalid type "${String(value)}".`,
  );
};

const requireNonEmptyString = (
  value: unknown,
  targetKey: string,
  index: number,
  field: string,
): string => {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(
      `Target "${targetKey}" parameter at index ${index} must define non-empty ${field}.`,
    );
  }

  return value;
};

const parseOptionalString = (
  value: unknown,
  targetKey: string,
  index: number,
  field: string,
): string | undefined => {
  if (value === undefined) {
    return undefined;
  }

  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(
      `Target "${targetKey}" parameter at index ${index} has invalid ${field}.`,
    );
  }

  return value;
};

const parseOptionalBoolean = (
  value: unknown,
  targetKey: string,
  index: number,
  field: string,
): boolean | undefined => {
  if (value === undefined) {
    return undefined;
  }

  if (typeof value !== 'boolean') {
    throw new Error(
      `Target "${targetKey}" parameter at index ${index} has invalid ${field}.`,
    );
  }

  return value;
};

const parseOptionalStringArray = (
  value: unknown,
  targetKey: string,
  index: number,
  field: string,
): readonly string[] | undefined => {
  if (value === undefined) {
    return undefined;
  }

  if (!Array.isArray(value)) {
    throw new Error(
      `Target "${targetKey}" parameter at index ${index} has invalid ${field}.`,
    );
  }

  if (value.some((item) => typeof item !== 'string' || item.trim().length === 0)) {
    throw new Error(
      `Target "${targetKey}" parameter at index ${index} has non-string items in ${field}.`,
    );
  }

  return value as readonly string[];
};

const parseOptionalScalar = (
  value: unknown,
  targetKey: string,
  index: number,
  field: string,
): ParameterScalarValue | undefined => {
  if (value === undefined) {
    return undefined;
  }

  if (
    typeof value !== 'string' &&
    typeof value !== 'number' &&
    typeof value !== 'boolean'
  ) {
    throw new Error(
      `Target "${targetKey}" parameter at index ${index} has invalid ${field}.`,
    );
  }

  return value;
};

export const formatParameterDefaultValue = (
  definition: ParameterDefinition,
): string => {
  if (definition.helpDefault !== undefined) {
    return definition.helpDefault;
  }

  if (definition.defaultExpression !== undefined) {
    return definition.defaultExpression;
  }

  const defaultValue = definition.default;

  if (defaultValue !== undefined) {
    return scalarValueToString(defaultValue);
  }

  return '';
};

const scalarValueToString = (value: ParameterScalarValue): string =>
  typeof value === 'boolean' ? (value ? 'true' : 'false') : String(value);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
