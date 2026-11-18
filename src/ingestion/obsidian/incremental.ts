import {
  diffRawItemsAgainstStored,
  fingerprintChunkTuples,
  planChunkSync,
  planSyncRecordAction,
  SyncChunkRefreshMode,
  SyncChunkSyncDecision,
  SyncChunkSyncDecisionInput,
  SyncChunkTuple,
  SyncRawItemDiff,
  SyncRecordActionPlan,
  SyncStoredRawItemRef,
  SyncStoredRecord,
} from '../engine';

export const OBSIDIAN_RELATION_TYPES_IN_SCOPE = [
  'outline_parent',
  'ref_page',
  'ref_block',
  'embed_block',
  'embed_page',
] as const;

export type ObsidianChunkTuple = SyncChunkTuple;
export type ObsidianStoredRecord = SyncStoredRecord;
export type ObsidianStoredRawItemRef = SyncStoredRawItemRef;
export type ObsidianRecordActionPlan = SyncRecordActionPlan;
export type ObsidianFileDiff = SyncRawItemDiff;
export type ObsidianChunkRefreshMode = SyncChunkRefreshMode;
export type ObsidianChunkSyncDecision = SyncChunkSyncDecision;
export type ObsidianChunkSyncDecisionInput = SyncChunkSyncDecisionInput;

export const planObsidianRecordAction = planSyncRecordAction;
export const fingerprintObsidianChunkTuples = fingerprintChunkTuples;
export const planObsidianChunkSync = planChunkSync;

export const diffObsidianFilesAgainstStoredRawItems = (input: {
  readonly files: readonly {
    readonly relativePath: string;
    readonly sha256: string;
  }[];
  readonly latestBySourcePath: Readonly<Record<string, ObsidianStoredRawItemRef | undefined>>;
}): ObsidianFileDiff =>
  diffRawItemsAgainstStored({
    items: input.files.map((file) => ({
      sourcePath: file.relativePath,
      sha256: file.sha256,
    })),
    latestBySourcePath: input.latestBySourcePath,
  });
