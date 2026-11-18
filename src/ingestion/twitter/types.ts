export interface TwitterManifestFileDescriptor {
  readonly fileName: string;
  readonly globalName: string;
  readonly count: number;
}

export interface TwitterManifestDatasetDescriptor {
  readonly files: readonly TwitterManifestFileDescriptor[];
  readonly mediaDirectory?: string;
}

export interface TwitterManifest {
  readonly userInfo: {
    readonly accountId: string;
    readonly userName: string;
    readonly displayName: string;
  };
  readonly archiveInfo: {
    readonly sizeBytes: string;
    readonly generationDate: string;
    readonly isPartialArchive: boolean;
    readonly maxPartSizeBytes: string;
  };
  readonly dataTypes: Readonly<
    Partial<Record<string, TwitterManifestDatasetDescriptor>>
  >;
}

export interface TwitterDatasetPart<T> {
  readonly datasetKey: string;
  readonly partIndex: number;
  readonly archiveEntryPath: string;
  readonly rows: readonly T[];
}

export interface TwitterArchiveDescriptor {
  readonly archivePath: string;
  readonly entries: readonly string[];
  readonly manifest: TwitterManifest;
}

export interface TwitterLoadedArchive {
  readonly archivePath: string;
  readonly entries: readonly string[];
  readonly manifest: TwitterManifest;
  readonly datasets: {
    readonly account: readonly TwitterDatasetPart<unknown>[];
    readonly profile: readonly TwitterDatasetPart<unknown>[];
    readonly tweets: readonly TwitterDatasetPart<unknown>[];
    readonly noteTweet: readonly TwitterDatasetPart<unknown>[];
    readonly like: readonly TwitterDatasetPart<unknown>[];
    readonly directMessages: readonly TwitterDatasetPart<unknown>[];
    readonly directMessagesGroup: readonly TwitterDatasetPart<unknown>[];
    readonly messageEvent: readonly TwitterDatasetPart<unknown>[];
    readonly follower: readonly TwitterDatasetPart<unknown>[];
    readonly following: readonly TwitterDatasetPart<unknown>[];
    readonly block: readonly TwitterDatasetPart<unknown>[];
    readonly mute: readonly TwitterDatasetPart<unknown>[];
    readonly screenNameChange: readonly TwitterDatasetPart<unknown>[];
    readonly verified: readonly TwitterDatasetPart<unknown>[];
    readonly phoneNumber: readonly TwitterDatasetPart<unknown>[];
    readonly emailAddressChange: readonly TwitterDatasetPart<unknown>[];
  };
}

export interface TwitterIdentityDraft {
  readonly stableKey: string;
  readonly externalId: string;
  readonly accountId?: string;
  readonly username?: string;
  readonly displayName?: string;
  readonly profileUrl?: string;
  readonly isPrimaryUser: boolean;
  readonly metadata: Record<string, unknown>;
}

export interface TwitterCollectionDraft {
  readonly externalId: string;
  readonly collectionTypeKey: 'twitter_dm_conversation';
  readonly title: string;
  readonly isPending: boolean | null;
  readonly isStillParticipant: boolean | null;
  readonly participantStableKeys: readonly string[];
  readonly metadata: Record<string, unknown>;
}

export interface TwitterRawItemDraft {
  readonly rawTypeKey: string;
  readonly sourcePath: string;
  readonly externalId?: string;
  readonly sourceTimestamp?: Date;
  readonly timezoneOffsetMinutes?: number;
  readonly payloadJson?: unknown;
  readonly textPayload?: string | null;
  readonly metadata?: Record<string, unknown>;
}

export interface TwitterParticipantDraft {
  readonly stableIdentityKey: string;
  readonly roleKey: string;
  readonly metadata?: Record<string, unknown>;
}

export interface TwitterMediaReferenceDraft {
  readonly archiveEntryPath: string;
  readonly roleKey: string;
  readonly sortOrder: number;
  readonly metadata: Record<string, unknown>;
}

export interface TwitterRelationDraft {
  readonly relationTypeKey: string;
  readonly toRecordTypeKey: string;
  readonly toExternalId: string;
  readonly metadata?: Record<string, unknown>;
}

export interface TwitterRecordDraft {
  readonly recordTypeKey:
    | 'twitter_tweet'
    | 'twitter_note_tweet'
    | 'twitter_like'
    | 'twitter_dm_message'
    | 'twitter_dm_event'
    | 'twitter_dm_transcript';
  readonly modality: 'TEXT' | 'MIXED';
  readonly externalId: string;
  readonly collectionExternalId?: string;
  readonly authorStableIdentityKey?: string;
  readonly occurredAt: Date | null;
  readonly sourceOrderKey: string | null;
  readonly recordMetadata: Record<string, unknown>;
  readonly version: {
    readonly title: string | null;
    readonly bodyText: string | null;
    readonly languageCode?: string;
    readonly startAt: Date | null;
    readonly endAt: Date | null;
    readonly metadata: Record<string, unknown>;
    readonly contentSignature: string;
  };
  readonly rawItem?: TwitterRawItemDraft;
  readonly participants: readonly TwitterParticipantDraft[];
  readonly relations: readonly TwitterRelationDraft[];
  readonly mediaReferences: readonly TwitterMediaReferenceDraft[];
  readonly transcriptUnits?: readonly TwitterTranscriptUnitDraft[];
}

export interface TwitterTranscriptUnitDraft {
  readonly unitKey: string;
  readonly sourceExternalId: string;
  readonly sourceRecordTypeKey: 'twitter_dm_message' | 'twitter_dm_event';
  readonly speakerName: string;
  readonly text: string;
  readonly startAt: Date;
  readonly endAt: Date;
}

export interface TwitterImportBundle {
  readonly archivePath: string;
  readonly manifest: TwitterManifest;
  readonly identities: readonly TwitterIdentityDraft[];
  readonly collections: readonly TwitterCollectionDraft[];
  readonly records: readonly TwitterRecordDraft[];
  readonly rawItems: readonly TwitterRawItemDraft[];
  readonly warnings: readonly string[];
  readonly metrics: {
    readonly tweetCount: number;
    readonly noteTweetCount: number;
    readonly likeCount: number;
    readonly dmConversationCount: number;
    readonly dmMessageCount: number;
    readonly dmEventCount: number;
    readonly dmTranscriptCount: number;
    readonly identityCount: number;
    readonly mediaReferenceCount: number;
    readonly warningCount: number;
    readonly rawItemCount: number;
  };
}

export interface ParsedTwitterAccount {
  readonly email: string;
  readonly createdVia: string;
  readonly username: string;
  readonly accountId: string;
  readonly createdAt: Date;
  readonly createdAtRaw: string;
  readonly accountDisplayName: string;
}

export interface ParsedTwitterProfile {
  readonly bio: string;
  readonly website: string;
  readonly location: string;
  readonly avatarMediaUrl?: string;
}

export interface ParsedTwitterTweet {
  readonly sourcePath: string;
  readonly archiveEntryPath: string;
  readonly rowIndex: number;
  readonly id: string;
  readonly createdAt: Date;
  readonly createdAtRaw: string;
  readonly fullText: string;
  readonly lang?: string;
  readonly source?: string;
  readonly inReplyToStatusId?: string;
  readonly inReplyToUserId?: string;
  readonly inReplyToScreenName?: string;
  readonly mentions: readonly {
    readonly accountId?: string;
    readonly username?: string;
    readonly displayName?: string;
  }[];
  readonly urls: readonly {
    readonly url: string;
    readonly expandedUrl?: string;
    readonly displayUrl?: string;
  }[];
  readonly media: readonly ParsedTwitterMediaEntity[];
  readonly editInfo?: unknown;
  readonly payload: Record<string, unknown>;
}

export interface ParsedTwitterNoteTweet {
  readonly sourcePath: string;
  readonly archiveEntryPath: string;
  readonly rowIndex: number;
  readonly id: string;
  readonly createdAt: Date;
  readonly createdAtRaw: string;
  readonly updatedAt?: Date;
  readonly updatedAtRaw?: string;
  readonly text: string;
  readonly mentions: readonly {
    readonly username: string;
  }[];
  readonly urls: readonly {
    readonly url?: string;
    readonly expandedUrl?: string;
    readonly displayUrl?: string;
  }[];
  readonly lifecycle?: unknown;
  readonly payload: Record<string, unknown>;
}

export interface ParsedTwitterLike {
  readonly sourcePath: string;
  readonly archiveEntryPath: string;
  readonly partIndex: number;
  readonly rowIndex: number;
  readonly tweetId: string;
  readonly fullText: string | null;
  readonly expandedUrl?: string;
  readonly payload: Record<string, unknown>;
}

export interface ParsedTwitterMediaEntity {
  readonly mediaId?: string;
  readonly urlToken?: string;
  readonly mediaUrl?: string;
  readonly mediaUrlHttps?: string;
  readonly expandedUrl?: string;
  readonly displayUrl?: string;
  readonly type?: string;
  readonly width?: number;
  readonly height?: number;
  readonly variantUrls: readonly string[];
  readonly payload: Record<string, unknown>;
}

export interface ParsedTwitterDmConversationChunk {
  readonly sourcePath: string;
  readonly archiveEntryPath: string;
  readonly rowIndex: number;
  readonly conversationId: string;
  readonly events: readonly ParsedTwitterDmConversationEntry[];
}

export interface ParsedTwitterDmConversationEntry {
  readonly sourcePath: string;
  readonly sourceTimestamp: Date;
  readonly sourceTimestampRaw: string;
  readonly stableEntryId: string;
  readonly eventType:
    | 'messageCreate'
    | 'participantsJoin'
    | 'participantsLeave'
    | 'conversationNameUpdate'
    | 'joinConversation';
  readonly payload: Record<string, unknown>;
}

export interface ParsedTwitterMessageEvent {
  readonly sourcePath: string;
  readonly archiveEntryPath: string;
  readonly rowIndex: number;
  readonly stableEntryId: string;
  readonly conversationId: string;
  readonly normalizedConversationId: string;
  readonly senderId: string;
  readonly messageId: string;
  readonly createdAt: Date;
  readonly createdAtRaw: string;
  readonly detail: Record<string, unknown>;
  readonly sequenceId?: string;
  readonly payload: Record<string, unknown>;
}
