export const OBSIDIAN_PAGE_RECORD_TYPE_KEY = 'note_page';
export const OBSIDIAN_BLOCK_RECORD_TYPE_KEY = 'note_block';

export type ObsidianRecordTypeKey =
  | typeof OBSIDIAN_PAGE_RECORD_TYPE_KEY
  | typeof OBSIDIAN_BLOCK_RECORD_TYPE_KEY;

export interface ObsidianRecordIdentity {
  readonly recordTypeKey: string;
  readonly externalId: string;
}

export const obsidianRecordIdentityKey = (identity: ObsidianRecordIdentity): string =>
  `${identity.recordTypeKey}::${identity.externalId}`;
