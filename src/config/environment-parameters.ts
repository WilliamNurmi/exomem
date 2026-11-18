import {
  getTargetParameterDefinitionMap,
  ParameterDefinition,
} from './parameter-registry';

export type RawParameterReader = (key: string) => string | undefined;

// Reads one registry target's parameters from the environment: the first
// non-empty env var wins, then the registry default. Expression defaults
// (`defaultExpression`) are documentation only; callers apply them.
export const createTargetParameterReader = (
  targetKey: string,
  environment: NodeJS.ProcessEnv,
): RawParameterReader => {
  const definitions = getTargetParameterDefinitionMap(targetKey);

  return (key) => {
    const definition = requireDefinition(definitions[key], targetKey, key);
    const fromEnvironment = (definition.envVars ?? [])
      .map((name) => environment[name]?.trim())
      .find((value) => value !== undefined && value.length > 0);
    const fallback = definition.default;

    return fromEnvironment ?? (fallback === undefined ? undefined : String(fallback));
  };
};

const requireDefinition = (
  definition: ParameterDefinition | undefined,
  targetKey: string,
  key: string,
): ParameterDefinition => {
  if (definition === undefined) {
    throw new Error(`Parameter "${key}" is missing from the ${targetKey} registry target.`);
  }

  return definition;
};
