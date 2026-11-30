import type { ReactionTarget, ChatReaction } from '../chat-history/reactions';
import { splitIntoBatches } from '../shared/batching';
import { sha256Hex } from '../shared/hash';
import { readTelegramFile } from './media';
import { fields, label, readDate, type TelegramEvent } from './read';

type EmojiFiles = ReadonlyMap<string, string | undefined>;
const nativeDocumentId = (id: string) => /^\d+$/u.test(id);

async function readEmojiFiles(root: string, events: readonly TelegramEvent[]) {
  const references = new Map(
    events.flatMap((event) => {
      const reactions = event.raw.reactions;
      if (!Array.isArray(reactions)) return [];
      return reactions.flatMap((value: unknown) => {
        const reaction = fields(value);
        const path = label(reaction.document_id);
        return reaction.type === 'custom_emoji' && path && !nativeDocumentId(path)
          ? [[path, event.locator] as const]
          : [];
      });
    })
  );
  const checksums = new Map<string, string | undefined>();
  for (const batch of splitIntoBatches([...references], 12)) {
    const files = await Promise.all(
      batch.map(
        async ([path, locator]) =>
          [path, (await readTelegramFile(root, path, locator))?.sha256] as const
      )
    );
    files.forEach(([path, hash]) => checksums.set(path, hash));
  }
  return checksums;
}

function reactionChoice(group: ReturnType<typeof fields>, files: EmojiFiles, locator: string) {
  if (group.type === 'emoji') return label(group.emoji);
  if (group.type === 'paid') return 'paid';
  if (group.type !== 'custom_emoji') return undefined;
  const document = label(group.document_id);
  if (document && nativeDocumentId(document)) return 'custom_emoji:' + document;
  const checksum = document && files.get(document);
  // Desktop can write a sticker filename into document_id. Only verified bytes identify that choice across exports.
  return checksum
    ? 'custom_emoji:sha256:' + checksum
    : 'custom_emoji:unresolved:' + sha256Hex(locator);
}

function reactionGroup(value: unknown, timezone: string, files: EmojiFiles, locator: string) {
  const group = fields(value);
  const emoji = reactionChoice(group, files, locator);
  if (!emoji || !Number.isSafeInteger(group.count) || Number(group.count) < 0) return undefined;
  const count = Number(group.count);
  const recent = Array.isArray(group.recent) ? group.recent : [];
  const named: ChatReaction[] = recent.map((entry: unknown) => {
    const actor = fields(entry);
    return {
      emoji,
      actor: label(actor.from) ?? null,
      actorKey: label(actor.from_id) ?? null,
      at: readDate(actor, 'date', timezone)?.toISOString() ?? null,
    };
  });
  const remainder = count - named.length;
  const items =
    remainder > 0
      ? [...named, { emoji, actor: null, actorKey: null, at: null, unattributedCount: remainder }]
      : named;
  return { emoji, count, items, partial: remainder !== 0 || named.some((r) => !r.actorKey) };
}

function telegramReactions(
  event: TelegramEvent,
  timezone: string,
  files: EmojiFiles,
  snapshot: string
): ReactionTarget {
  const values = event.raw.reactions;
  const groups = Array.isArray(values)
    ? values.map((v, index) =>
        reactionGroup(v, timezone, files, snapshot + event.locator + '/reactions/' + index)
      )
    : [];
  const recognized = groups.flatMap((g) => (g ? [g] : []));
  const completeCounts = Array.isArray(values) && recognized.length === values.length;
  return {
    externalId: event.id,
    chat: event.chat,
    author: event.sender,
    locator: event.locator,
    parts: [
      ...(event.body ? ['text'] : []),
      ...[
        'photo',
        'file',
        'poll',
        'action',
        'location_information',
        'contact_information',
        'rich_message',
      ].filter((k) => Boolean(event.raw[k])),
    ],
    coverage: completeCounts ? 'counts' : 'unavailable',
    unresolvedChoicePrefix: recognized.some((g) => g.emoji.startsWith('custom_emoji:unresolved:'))
      ? 'custom_emoji:'
      : undefined,
    partialActorLists: recognized.filter((g) => g.partial).map((g) => g.emoji),
    reactions: recognized.flatMap((g) => g.items),
  };
}

export async function buildTelegramReactionTargets(
  root: string,
  events: readonly TelegramEvent[],
  timezone: string,
  snapshot: string
) {
  const files = await readEmojiFiles(root, events);
  return events.map((event) => telegramReactions(event, timezone, files, snapshot));
}
