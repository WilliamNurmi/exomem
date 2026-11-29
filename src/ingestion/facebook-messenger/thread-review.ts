import { readFile } from 'node:fs/promises';

import { groupByToMap } from '../engine/grouping';
import { normalizeText } from '../shared/text-normalization';
import { extractMessengerThreadExternalIdFromThreadPath } from './thread-identifiers';
import { isMessengerTombstoneDisplayName } from './transcript-history';
import { ParsedConversationFile } from './types';

export const isDefaultMessengerThread = (path: string): boolean =>
  path.startsWith('inbox/') || path.startsWith('e2ee_cutover/');

export const matchesThreadScope = (
  threadPath: string,
  selectedIds?: ReadonlySet<string>
): boolean =>
  selectedIds === undefined
    ? isDefaultMessengerThread(threadPath)
    : selectedIds.has(extractMessengerThreadExternalIdFromThreadPath(threadPath));

export const readMessengerThreadIds = async (path: string): Promise<readonly string[]> => {
  const ids: unknown = JSON.parse(await readFile(path, 'utf8'));
  if (
    !Array.isArray(ids) ||
    !ids.length ||
    !ids.every((id) => typeof id === 'string' && /^\d+$/.test(id))
  ) {
    throw new Error(
      '--thread-ids-file must contain a nonempty JSON array of numeric thread IDs written as strings.'
    );
  }
  return [...new Set<string>(ids)];
};

const display = (value: string): string => normalizeText(value).normalizedText;
const matchKey = (value: string): string => display(value).toLowerCase();

const summarizeThread = (threadId: string, pages: readonly ParsedConversationFile[]) => {
  const first = pages[0].conversation;
  const names = [
    ...new Set(
      pages.flatMap(({ conversation }) => conversation.participants.map((p) => display(p.name)))
    ),
  ];
  const senders = new Set(
    pages.flatMap(({ conversation }) =>
      conversation.messages.filter((m) => m.content?.trim()).map((m) => matchKey(m.sender_name))
    )
  );
  return {
    threadId,
    title: display(first.title),
    category: first.thread_path.split('/')[0],
    messageCount: pages.reduce((sum, page) => sum + page.conversation.messages.length, 0),
    participantCount: Math.max(...pages.map((page) => page.conversation.participants.length)),
    names,
    senders,
    standard: isDefaultMessengerThread(first.thread_path),
  };
};

type ThreadSummary = ReturnType<typeof summarizeThread>;

const sharedOwner = (direct: readonly ThreadSummary[]): string | undefined => {
  if (direct.length === 0) return undefined;
  const shared = direct[0].names
    .map(matchKey)
    .filter((name) =>
      direct.every((row) => row.names.some((participant) => matchKey(participant) === name))
    );
  return shared.length === 1 && !isMessengerTombstoneDisplayName(shared[0])
    ? shared[0]
    : undefined;
};

export const reviewMessengerThreads = (
  files: readonly ParsedConversationFile[],
  primaryUserName?: string
) => {
  const groups = groupByToMap(files, ({ conversation }) =>
    extractMessengerThreadExternalIdFromThreadPath(conversation.thread_path)
  );
  const summaries = [...groups].map(([threadId, pages]) => summarizeThread(threadId, pages));
  const direct = summaries.filter(
    (row) => row.standard && row.participantCount === 2 && row.names.length === 2
  );
  const owner = primaryUserName ? matchKey(primaryUserName) : sharedOwner(direct);
  const known = new Set(
    direct.flatMap((row) =>
      owner && row.senders.has(owner) && row.names.some((name) => matchKey(name) === owner)
        ? row.names
            .filter(
              (name) =>
                matchKey(name) !== owner &&
                row.senders.has(matchKey(name)) &&
                !isMessengerTombstoneDisplayName(name)
            )
            .map(matchKey)
        : []
    )
  );
  return {
    ownerIdentified: Boolean(owner),
    threads: summaries.map(({ names, senders, standard, ...summary }) => ({
      ...summary,
      includedByDefault: standard,
      knownParticipants: names.filter((name) => known.has(matchKey(name))),
      ownerAndOtherSentText: owner === undefined ? null : senders.has(owner) && senders.size > 1,
    })),
  };
};
