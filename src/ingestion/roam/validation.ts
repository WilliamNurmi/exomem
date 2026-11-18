import {
  RoamBlockNodeRaw,
  RoamPageNodeRaw,
} from './types';

export const parseRoamExportJson = (rawJson: string, sourcePath: string): unknown => {
  try {
    return JSON.parse(rawJson) as unknown;
  } catch (error) {
    throw new Error(
      `Roam export "${sourcePath}" is not valid JSON: ${errorToMessage(error)}`,
    );
  }
};

export const validateRoamExportShape = (
  value: unknown,
  sourcePath: string,
): readonly RoamPageNodeRaw[] => {
  if (!Array.isArray(value)) {
    throw new Error(
      `Roam export "${sourcePath}" must be a top-level JSON array of page objects.`,
    );
  }

  const pages = value.map((candidate, pageIndex) =>
    validatePageNode(candidate, sourcePath, pageIndex),
  );

  enforceUidNamespaceInvariants(pages, sourcePath);

  return pages;
};

const validatePageNode = (
  candidate: unknown,
  sourcePath: string,
  pageIndex: number,
): RoamPageNodeRaw => {
  if (!isPlainObject(candidate)) {
    throw new Error(
      `Roam export "${sourcePath}" page[${pageIndex}] must be an object.`,
    );
  }

  const uid = readRequiredString(candidate, 'uid', context(sourcePath, pageIndex));
  const title = readRequiredString(candidate, 'title', context(sourcePath, pageIndex));
  const editTime = readRequiredFiniteNumber(
    candidate,
    'edit-time',
    context(sourcePath, pageIndex),
  );
  const createTime = readOptionalFiniteNumber(
    candidate,
    'create-time',
    context(sourcePath, pageIndex),
  );
  const children = readOptionalChildren(
    candidate.children,
    sourcePath,
    `page[${pageIndex}] uid=${uid}`,
  );

  return {
    uid,
    title,
    'edit-time': editTime,
    'create-time': createTime,
    ':edit/user': readOptionalUserReference(candidate[':edit/user']),
    ':create/user': readOptionalUserReference(candidate[':create/user']),
    ':log/id': readOptionalFiniteNumber(candidate, ':log/id', context(sourcePath, pageIndex)),
    ':children/view-type': readOptionalString(
      candidate,
      ':children/view-type',
      context(sourcePath, pageIndex),
    ),
    children,
  };
};

const validateBlockNode = (
  candidate: unknown,
  sourcePath: string,
  contextLabel: string,
): RoamBlockNodeRaw => {
  if (!isPlainObject(candidate)) {
    throw new Error(
      `Roam export "${sourcePath}" ${contextLabel} block must be an object.`,
    );
  }

  const uid = readRequiredString(candidate, 'uid', `${contextLabel} block`);
  const text = readRequiredTypedString(
    candidate,
    'string',
    `${contextLabel} block uid=${uid}`,
  );
  const editTime = readRequiredFiniteNumber(
    candidate,
    'edit-time',
    `${contextLabel} block uid=${uid}`,
  );
  const createTime = readOptionalFiniteNumber(
    candidate,
    'create-time',
    `${contextLabel} block uid=${uid}`,
  );
  const children = readOptionalChildren(
    candidate.children,
    sourcePath,
    `${contextLabel} block uid=${uid}`,
  );

  return {
    uid,
    string: text,
    'edit-time': editTime,
    'create-time': createTime,
    ':edit/user': readOptionalUserReference(candidate[':edit/user']),
    ':create/user': readOptionalUserReference(candidate[':create/user']),
    children,
    refs: readOptionalUidReferenceArray(candidate.refs, `${contextLabel} block uid=${uid}.refs`),
    ':block/refs': readOptionalBlockUidReferenceArray(
      candidate[':block/refs'],
      `${contextLabel} block uid=${uid}.:block/refs`,
    ),
    ':children/view-type': readOptionalString(
      candidate,
      ':children/view-type',
      `${contextLabel} block uid=${uid}`,
    ),
    heading: readOptionalHeading(candidate, `${contextLabel} block uid=${uid}`),
    props: readOptionalRecord(candidate.props, `${contextLabel} block uid=${uid}.props`),
    ':block/props': readOptionalRecord(
      candidate[':block/props'],
      `${contextLabel} block uid=${uid}.:block/props`,
    ),
  };
};

const readOptionalChildren = (
  value: unknown,
  sourcePath: string,
  contextLabel: string,
): readonly RoamBlockNodeRaw[] | undefined => {
  if (value === undefined) {
    return undefined;
  }

  if (!Array.isArray(value)) {
    throw new Error(
      `Roam export "${sourcePath}" ${contextLabel}.children must be an array when present.`,
    );
  }

  return value.map((child, childIndex) =>
    validateBlockNode(child, sourcePath, `${contextLabel}.children[${childIndex}]`),
  );
};

const enforceUidNamespaceInvariants = (
  pages: readonly RoamPageNodeRaw[],
  sourcePath: string,
): void => {
  const pageUids = pages.map((page) => page.uid);
  const duplicatePageUids = findDuplicateValues(pageUids);

  if (duplicatePageUids.length > 0) {
    throw new Error(
      `Roam export "${sourcePath}" contains duplicate page UIDs: ${duplicatePageUids.join(', ')}`,
    );
  }

  const blockNodes = pages.flatMap((page) =>
    collectBlockNodesRecursively(page.children ?? []),
  );
  const blockUids = blockNodes.map((block) => block.uid);
  const duplicateBlockUids = findDuplicateValues(blockUids);

  if (duplicateBlockUids.length > 0) {
    throw new Error(
      `Roam export "${sourcePath}" contains duplicate block UIDs: ${duplicateBlockUids.join(', ')}`,
    );
  }

  const pageUidSet = new Set(pageUids);
  const crossNamespaceCollisions = blockUids.filter((uid) => pageUidSet.has(uid));

  if (crossNamespaceCollisions.length > 0) {
    throw new Error(
      `Roam export "${sourcePath}" contains UID collisions between page and block namespaces: ${unique(crossNamespaceCollisions).join(', ')}`,
    );
  }
};

const collectBlockNodesRecursively = (
  blocks: readonly RoamBlockNodeRaw[],
): readonly RoamBlockNodeRaw[] =>
  blocks.flatMap((block) => [
    block,
    ...collectBlockNodesRecursively(block.children ?? []),
  ]);

const readRequiredString = (
  value: Record<string, unknown>,
  key: string,
  contextLabel: string,
): string => {
  const raw = value[key];

  if (typeof raw !== 'string' || raw.trim().length === 0) {
    throw new Error(`${contextLabel} must define non-empty string field "${key}".`);
  }

  return raw;
};

const readRequiredTypedString = (
  value: Record<string, unknown>,
  key: string,
  contextLabel: string,
): string => {
  const raw = value[key];

  if (typeof raw !== 'string') {
    throw new Error(`${contextLabel} must define string field "${key}".`);
  }

  return raw;
};

const readOptionalString = (
  value: Record<string, unknown>,
  key: string,
  contextLabel: string,
): string | undefined => {
  const raw = value[key];

  if (raw === undefined) {
    return undefined;
  }

  if (typeof raw !== 'string') {
    throw new Error(`${contextLabel} field "${key}" must be a string when present.`);
  }

  return raw;
};

const readRequiredFiniteNumber = (
  value: Record<string, unknown>,
  key: string,
  contextLabel: string,
): number => {
  const raw = value[key];

  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    throw new Error(`${contextLabel} must define finite number field "${key}".`);
  }

  return raw;
};

const readOptionalFiniteNumber = (
  value: Record<string, unknown>,
  key: string,
  contextLabel: string,
): number | undefined => {
  const raw = value[key];

  if (raw === undefined) {
    return undefined;
  }

  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    throw new Error(`${contextLabel} field "${key}" must be a finite number when present.`);
  }

  return raw;
};

const readOptionalHeading = (
  value: Record<string, unknown>,
  contextLabel: string,
): 1 | 2 | 3 | undefined => {
  const raw = value.heading;

  if (raw === undefined) {
    return undefined;
  }

  if (raw === 1 || raw === 2 || raw === 3) {
    return raw;
  }

  throw new Error(`${contextLabel} field "heading" must be 1, 2, or 3 when present.`);
};

const readOptionalUserReference = (
  value: unknown,
): { readonly ':user/uid'?: string } | undefined => {
  if (value === undefined) {
    return undefined;
  }

  if (!isPlainObject(value)) {
    throw new Error('Roam user reference payload must be an object when present.');
  }

  const userUid = value[':user/uid'];

  if (userUid === undefined) {
    return {};
  }

  if (typeof userUid !== 'string') {
    throw new Error('Roam user reference field ":user/uid" must be a string when present.');
  }

  return {
    ':user/uid': userUid,
  };
};

const readOptionalUidReferenceArray = (
  value: unknown,
  contextLabel: string,
): readonly { readonly uid?: string }[] | undefined => {
  if (value === undefined) {
    return undefined;
  }

  if (!Array.isArray(value)) {
    throw new Error(`${contextLabel} must be an array when present.`);
  }

  return value.map((entry, index) => {
    if (!isPlainObject(entry)) {
      throw new Error(`${contextLabel}[${index}] must be an object.`);
    }

    const uid = entry.uid;

    if (uid !== undefined && typeof uid !== 'string') {
      throw new Error(`${contextLabel}[${index}].uid must be a string when present.`);
    }

    return {
      uid,
    };
  });
};

const readOptionalBlockUidReferenceArray = (
  value: unknown,
  contextLabel: string,
): readonly { readonly ':block/uid'?: string }[] | undefined => {
  if (value === undefined) {
    return undefined;
  }

  if (!Array.isArray(value)) {
    throw new Error(`${contextLabel} must be an array when present.`);
  }

  return value.map((entry, index) => {
    if (!isPlainObject(entry)) {
      throw new Error(`${contextLabel}[${index}] must be an object.`);
    }

    const blockUid = entry[':block/uid'];

    if (blockUid !== undefined && typeof blockUid !== 'string') {
      throw new Error(`${contextLabel}[${index}].:block/uid must be a string when present.`);
    }

    return {
      ':block/uid': blockUid,
    };
  });
};

const readOptionalRecord = (
  value: unknown,
  contextLabel: string,
): Record<string, unknown> | undefined => {
  if (value === undefined) {
    return undefined;
  }

  if (!isPlainObject(value)) {
    throw new Error(`${contextLabel} must be an object when present.`);
  }

  return value;
};

const findDuplicateValues = (values: readonly string[]): readonly string[] => {
  const counts = values.reduce<Record<string, number>>(
    (accumulator, value) => ({
      ...accumulator,
      [value]: (accumulator[value] ?? 0) + 1,
    }),
    {},
  );

  return Object.entries(counts)
    .filter(([, count]) => count > 1)
    .map(([value]) => value)
    .sort((left, right) => left.localeCompare(right));
};

const unique = (values: readonly string[]): readonly string[] =>
  values.reduce<readonly string[]>(
    (accumulator, value) =>
      accumulator.includes(value) ? accumulator : [...accumulator, value],
    [],
  );

const context = (sourcePath: string, pageIndex: number): string =>
  `Roam export "${sourcePath}" page[${pageIndex}]`;

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const errorToMessage = (error: unknown): string => {
  if (error instanceof Error) {
    return error.message;
  }

  return String(error);
};
