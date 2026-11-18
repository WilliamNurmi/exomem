interface ToolTextContent {
  type: 'text';
  text: string;
}

export interface ToolImageContent {
  type: 'image';
  data: string;
  mimeType: string;
}

export interface ToolImage {
  readonly data: string;
  readonly mimeType: string;
}

// `notice` becomes a leading text block, e.g. the demo-workspace label that
// must precede every result served from synthetic data.
// `images` follow the text block as image content (thumbnails of a record's
// image assets); hosts that ignore images still get the complete text.
export const createToolSuccessResult = (
  payload: unknown,
  options?: {
    readonly text?: string;
    readonly notice?: string;
    readonly images?: readonly ToolImage[];
  },
): {
  content: (ToolTextContent | ToolImageContent)[];
  structuredContent: Record<string, unknown>;
} => ({
  content: [
    ...toNoticeContent(options?.notice),
    {
      type: 'text',
      text: enforceTextBudget(
        options?.text ?? renderFallbackText(payload),
      ),
    },
    ...(options?.images ?? []).map((image): ToolImageContent => ({ type: 'image', data: image.data, mimeType: image.mimeType })),
  ],
  structuredContent: toStructuredContent(payload),
});

export const createToolErrorResult = (
  error: unknown,
  options?: {
    readonly notice?: string;
  },
): {
  isError: true;
  content: ToolTextContent[];
} => ({
  isError: true,
  content: [
    ...toNoticeContent(options?.notice),
    {
      type: 'text',
      text: error instanceof Error ? error.message : String(error),
    },
  ],
});

const toNoticeContent = (notice: string | undefined): ToolTextContent[] =>
  notice === undefined
    ? []
    : [
        {
          type: 'text',
          text: notice,
        },
      ];

const toStructuredContent = (payload: unknown): Record<string, unknown> => {
  if (typeof payload === 'object' && payload !== null && !Array.isArray(payload)) {
    return payload as Record<string, unknown>;
  }

  return {
    value: payload,
  };
};

const TOOL_TEXT_BUDGET_CHARS = 12_000;
const TOOL_TEXT_TRUNCATION_HINT = [
  '[truncated to keep MCP payload stable]',
  'Use cursor/sectionCursor paging, reduce topK, or open resources.recordMarkdownUri.',
].join(' ');

const renderFallbackText = (payload: unknown): string => {
  if (typeof payload === 'string') {
    return payload;
  }

  if (typeof payload === 'object' && payload !== null) {
    return JSON.stringify(payload);
  }

  return String(payload);
};

const enforceTextBudget = (text: string): string => {
  if (text.length <= TOOL_TEXT_BUDGET_CHARS) {
    return text;
  }

  const suffix = `\n\n${TOOL_TEXT_TRUNCATION_HINT}`;
  const safeHeadLength = Math.max(0, TOOL_TEXT_BUDGET_CHARS - suffix.length);

  return `${text.slice(0, safeHeadLength)}${suffix}`;
};
