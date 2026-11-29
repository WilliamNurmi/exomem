import { basename } from 'node:path';

import { SyncRawItemDraft } from '../engine';
import { extractMessengerThreadExternalIdFromThreadPath } from '../facebook-messenger/thread-identifiers';
import { ParsedConversationFile } from '../facebook-messenger/types';
import { validateConversation } from '../facebook-messenger/validation';
import { metaPage } from '../meta/page';
import { listZipArchivePaths, listZipEntries, readZipTextFile } from '../shared/zip-archive';

import { decodeMetaText } from '../meta/text';

const THREAD_PAGE =
  /(?:^|\/)(your_instagram_activity\/messages\/([^/]+\/[^/]+)\/message_([1-9]\d*)\.json)$/u;
const PROFILE = /(?:^|\/)personal_information\/personal_information\/personal_information\.json$/u;
export const PAGE_RAW_TYPE = 'instagram_thread_page_json';

export interface InstagramPage extends ParsedConversationFile {
  readonly threadId: string;
  readonly rawItem: SyncRawItemDraft;
  readonly originalMessages: readonly Record<string, unknown>[];
}

const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

export function parseInstagramPage(
  entry: string,
  text: string,
  archiveName: string
): InstagramPage {
  const match = THREAD_PAGE.exec(entry);
  if (!match) throw new Error('Expected an Instagram message_N.json page.');
  const [, sourcePath, threadPath, number] = match;
  const raw: unknown = JSON.parse(text);
  if (
    !object(raw) ||
    raw.thread_path !== threadPath ||
    !Array.isArray(raw.messages) ||
    !raw.messages.every(object)
  ) {
    throw new Error(
      `Invalid Instagram page ${entry}. Check thread_path and messages in the JSON export.`
    );
  }
  const conversation = validateConversation({ magic_words: [], ...raw }, entry);
  conversation.messages.forEach((message, index) => {
    if (
      !Number.isSafeInteger(message.timestamp_ms) ||
      !Number.isFinite(new Date(message.timestamp_ms).getTime())
    ) {
      throw new Error(`Invalid millisecond timestamp in ${entry} at message ${index}.`);
    }
  });
  return {
    archivePath: sourcePath,
    fileIndex: Number(number),
    threadId: extractMessengerThreadExternalIdFromThreadPath(threadPath),
    conversation,
    originalMessages: raw.messages,
    rawItem: metaPage(PAGE_RAW_TYPE, sourcePath, text, raw, archiveName, entry),
  };
}

const readProfile = (text: string) => {
  const raw: unknown = JSON.parse(text);
  if (!object(raw) || !Array.isArray(raw.profile_user)) return undefined;
  const profile: unknown = raw.profile_user[0];
  if (!object(profile) || !object(profile.string_map_data)) return undefined;
  const { Username, Name } = profile.string_map_data;
  return {
    username: object(Username) && typeof Username.value === 'string' ? Username.value : undefined,
    name: object(Name) && typeof Name.value === 'string' ? decodeMetaText(Name.value) : undefined,
  };
};

export async function loadInstagramExport(directory: string) {
  const archives = (await listZipArchivePaths(directory)).filter(
    (path) => !basename(path).startsWith('._')
  );
  const members = (
    await Promise.all(
      archives.map(async (archive) =>
        (await listZipEntries(archive))
          .filter(
            (entry) =>
              !entry.split('/').includes('__MACOSX') &&
              (THREAD_PAGE.test(entry) || PROFILE.test(entry))
          )
          .map((entry) => ({ archive, entry }))
      )
    )
  ).flat();
  // Read one JSON member at a time. Media-only ZIP parts need no extraction.
  const pages = new Map<string, InstagramPage>();
  const profiles = new Map<string, ReturnType<typeof readProfile>>();
  await members.reduce<Promise<void>>(async (previous, { archive, entry }) => {
    await previous;
    const text = await readZipTextFile(archive, entry);
    if (PROFILE.test(entry)) {
      const profile = readProfile(text);
      if (profile?.username) profiles.set(profile.username, profile);
      return;
    }
    const page = parseInstagramPage(entry, text, basename(archive));
    const key = `${page.threadId}:${page.fileIndex}`;
    const existing = pages.get(key);
    if (existing && existing.rawItem.sha256 !== page.rawItem.sha256) {
      throw new Error(
        `Conflicting copies of Instagram thread page ${entry}. Stage only parts of one export per run.`
      );
    }
    if (!existing) pages.set(key, page);
  }, Promise.resolve());
  if (!pages.size)
    throw new Error(
      'No Instagram message JSON pages found. Stage the ZIP parts of an Instagram profile export with Messages in JSON format.'
    );
  if (profiles.size > 1)
    throw new Error('Multiple Instagram profiles found. Stage one profile export at a time.');
  const sortedPages = [...pages.values()].sort((a, b) => a.fileIndex - b.fileIndex);
  const pathsById = new Map(sortedPages.map((p) => [p.threadId, p.conversation.thread_path]));
  if (sortedPages.some((p) => pathsById.get(p.threadId) !== p.conversation.thread_path)) {
    throw new Error(
      'One Instagram thread has multiple paths. Stage only parts of one export per run.'
    );
  }
  return { pages: sortedPages, profileName: [...profiles.values()][0]?.name };
}
