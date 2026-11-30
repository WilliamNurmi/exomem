import type { ExomemFilter, TextViewKey } from './types';

export interface ChunkViewConfig {
  readonly chunkTypeKey?: string;
  readonly profileKey?: string;
  readonly fallback: 'bodyText' | 'none';
}

export interface AgentViewConfig {
  readonly derivedFrom: 'rendered' | 'canonical';
  readonly header: boolean;
}

export interface RecordViewMapping {
  readonly recordTypeKey: string;
  readonly views: {
    readonly canonical?: ChunkViewConfig;
    readonly rendered?: ChunkViewConfig;
    readonly agent?: AgentViewConfig;
  };
}

const DEFAULT_RECORD_VIEW_MAPPING: RecordViewMapping = {
  recordTypeKey: '*',
  views: {
    canonical: {
      fallback: 'bodyText',
    },
    rendered: {
      fallback: 'bodyText',
    },
    agent: {
      derivedFrom: 'rendered',
      header: true,
    },
  },
};

const RECORD_VIEW_MAPPINGS: readonly RecordViewMapping[] = [
  {
    recordTypeKey: 'twitter_tweet',
    views: {
      canonical: {
        chunkTypeKey: 'document_atomic',
        fallback: 'bodyText',
      },
      rendered: {
        chunkTypeKey: 'document_window',
        fallback: 'bodyText',
      },
      agent: {
        derivedFrom: 'rendered',
        header: true,
      },
    },
  },
  {
    recordTypeKey: 'twitter_note_tweet',
    views: {
      canonical: {
        chunkTypeKey: 'document_atomic',
        fallback: 'bodyText',
      },
      rendered: {
        chunkTypeKey: 'document_window',
        fallback: 'bodyText',
      },
      agent: {
        derivedFrom: 'rendered',
        header: true,
      },
    },
  },
  {
    recordTypeKey: 'twitter_like',
    views: {
      canonical: {
        chunkTypeKey: 'document_atomic',
        fallback: 'bodyText',
      },
      rendered: {
        chunkTypeKey: 'document_window',
        fallback: 'bodyText',
      },
      agent: {
        derivedFrom: 'rendered',
        header: true,
      },
    },
  },
  {
    recordTypeKey: 'twitter_dm_transcript',
    views: {
      canonical: {
        chunkTypeKey: 'message_window',
        fallback: 'bodyText',
      },
      rendered: {
        chunkTypeKey: 'message_window',
        fallback: 'bodyText',
      },
      agent: {
        derivedFrom: 'rendered',
        header: true,
      },
    },
  },
  {
    recordTypeKey: 'twitter_dm_message',
    views: {
      canonical: {
        fallback: 'bodyText',
      },
      rendered: {
        fallback: 'bodyText',
      },
      agent: {
        derivedFrom: 'rendered',
        header: true,
      },
    },
  },
  {
    recordTypeKey: 'twitter_dm_event',
    views: {
      canonical: {
        fallback: 'bodyText',
      },
      rendered: {
        fallback: 'bodyText',
      },
      agent: {
        derivedFrom: 'rendered',
        header: true,
      },
    },
  },
  ...['apple_messages_chat_transcript', 'whatsapp_chat_transcript', 'telegram_chat_transcript'].map((recordTypeKey): RecordViewMapping => ({
    recordTypeKey,
    views: {
      canonical: { chunkTypeKey: 'message_window', fallback: 'bodyText' },
      rendered: { chunkTypeKey: 'message_window', fallback: 'bodyText' },
      agent: { derivedFrom: 'rendered', header: true },
    },
  })),
  {
    recordTypeKey: 'messenger_message',
    views: {
      canonical: {
        fallback: 'bodyText',
      },
      rendered: {
        fallback: 'bodyText',
      },
      agent: {
        derivedFrom: 'rendered',
        header: true,
      },
    },
  },
  {
    recordTypeKey: 'messenger_thread_transcript',
    views: {
      canonical: {
        fallback: 'bodyText',
      },
      rendered: {
        fallback: 'bodyText',
      },
      agent: {
        derivedFrom: 'rendered',
        header: true,
      },
    },
  },
  {
    recordTypeKey: 'note_block',
    views: {
      canonical: {
        chunkTypeKey: 'block_canonical',
        fallback: 'bodyText',
      },
      rendered: {
        chunkTypeKey: 'block_rendered',
        fallback: 'bodyText',
      },
      agent: {
        derivedFrom: 'rendered',
        header: true,
      },
    },
  },
  {
    recordTypeKey: 'note_page',
    views: {
      canonical: {
        fallback: 'bodyText',
      },
      rendered: {
        chunkTypeKey: 'page_rendered_section',
        fallback: 'bodyText',
      },
      agent: {
        derivedFrom: 'rendered',
        header: true,
      },
    },
  },
  {
    recordTypeKey: 'voice_recording',
    views: {
      canonical: {
        chunkTypeKey: 'transcript_window',
        fallback: 'bodyText',
      },
      rendered: {
        chunkTypeKey: 'transcript_window',
        fallback: 'bodyText',
      },
      agent: {
        derivedFrom: 'rendered',
        header: true,
      },
    },
  },
  ...['music_track_play', 'podcast_episode_play', 'audiobook_chapter_play'].map((recordTypeKey): RecordViewMapping => ({
    recordTypeKey,
    views: {
      canonical: { chunkTypeKey: 'document_window', fallback: 'bodyText' },
      rendered: { chunkTypeKey: 'document_window', fallback: 'bodyText' },
      agent: { derivedFrom: 'rendered', header: true },
    },
  })),
  DEFAULT_RECORD_VIEW_MAPPING,
];

const SEARCH_FALLBACK_CHUNK_TYPES: Readonly<Record<Exclude<TextViewKey, 'agent'>, readonly string[]>> = {
  canonical: ['message_window'],
  rendered: ['message_window'],
};

const NOTE_SOURCE_KEYS = ['obsidian', 'roam', 'notion', 'apple_notes'] as const;
const NOTE_SOURCE_CATEGORY_KEYS = ['notes'] as const;
const NOTE_RECORD_TYPE_KEYS = ['note_page', 'note_block'] as const;

const NOTE_SEARCH_CHUNK_TYPES: Readonly<
  Record<Exclude<TextViewKey, 'agent'>, readonly string[]>
> = {
  canonical: ['block_canonical'],
  rendered: ['page_rendered_section', 'page_outline_rendered', 'block_rendered'],
};

export const listRecordViewMappings = (): readonly RecordViewMapping[] =>
  RECORD_VIEW_MAPPINGS.filter((mapping) => mapping.recordTypeKey !== '*');

export const resolveRecordViewMapping = (recordTypeKey: string): RecordViewMapping => {
  const exact = RECORD_VIEW_MAPPINGS.find((mapping) => mapping.recordTypeKey === recordTypeKey);

  if (exact !== undefined) {
    return exact;
  }

  return DEFAULT_RECORD_VIEW_MAPPING;
};

export const resolveSearchChunkDefaults = (
  textView: Exclude<TextViewKey, 'agent'>,
): readonly string[] => {
  const values = listRecordViewMappings()
    .map((mapping) => mapping.views[textView]?.chunkTypeKey)
    .filter((chunkTypeKey): chunkTypeKey is string =>
      typeof chunkTypeKey === 'string' && chunkTypeKey.trim().length > 0,
    );
  const fallback = SEARCH_FALLBACK_CHUNK_TYPES[textView];

  return Array.from(new Set([...values, ...fallback]));
};

export const resolveSearchChunkTypes = (input: {
  readonly textView: Exclude<TextViewKey, 'agent'>;
  readonly filter?: Pick<
    ExomemFilter,
    'sourceKeys' | 'sourceCategoryKeys' | 'recordTypeKeys'
  >;
  readonly requestedChunkTypeKeys?: readonly string[];
}): readonly string[] => {
  if (input.requestedChunkTypeKeys !== undefined) {
    return input.requestedChunkTypeKeys;
  }

  return isNoteScopedFilter(input.filter)
    ? NOTE_SEARCH_CHUNK_TYPES[input.textView]
    : resolveSearchChunkDefaults(input.textView);
};

const isNoteScopedFilter = (
  filter:
    | Pick<ExomemFilter, 'sourceKeys' | 'sourceCategoryKeys' | 'recordTypeKeys'>
    | undefined,
): boolean =>
  containsOnlyKnownValues(filter?.sourceKeys, NOTE_SOURCE_KEYS) ||
  containsOnlyKnownValues(filter?.sourceCategoryKeys, NOTE_SOURCE_CATEGORY_KEYS) ||
  containsOnlyKnownValues(filter?.recordTypeKeys, NOTE_RECORD_TYPE_KEYS);

const containsOnlyKnownValues = (
  values: readonly string[] | undefined,
  knownValues: readonly string[],
): boolean => {
  const normalizedValues = normalizeStringList(values);
  const knownValueSet = new Set(knownValues);

  return (
    normalizedValues !== undefined &&
    normalizedValues.every((value) => knownValueSet.has(value))
  );
};

const normalizeStringList = (
  values: readonly string[] | undefined,
): readonly string[] | undefined => {
  const normalized = (values ?? [])
    .map((value) => value.trim())
    .filter((value) => value.length > 0);
  const unique = Array.from(new Set(normalized));

  return unique.length === 0 ? undefined : unique;
};
