import type { SyncRawItemDraft, SyncRawItemLink } from '../engine';

export interface MessengerParticipant {
  readonly name: string;
}

export interface MessengerReaction {
  readonly reaction: string;
  readonly actor: string;
  readonly timestamp?: number;
}

export interface MessengerAttachmentReference {
  readonly uri: string;
  readonly creation_timestamp?: number;
}

export interface MessengerMessage {
  readonly sender_name: string;
  readonly timestamp_ms: number;
  readonly content?: string;
  readonly is_geoblocked_for_viewer?: boolean;
  readonly is_unsent_image_by_messenger_kid_parent?: boolean;
  readonly is_unsent?: boolean;
  readonly missed?: boolean;
  readonly call_duration?: number;
  readonly ip?: string;
  readonly reactions?: readonly MessengerReaction[];
  readonly photos?: readonly MessengerAttachmentReference[];
  readonly videos?: readonly MessengerAttachmentReference[];
  readonly gifs?: readonly MessengerAttachmentReference[];
  readonly audio_files?: readonly MessengerAttachmentReference[];
  readonly files?: readonly MessengerAttachmentReference[];
  readonly sticker?: {
    readonly uri?: string;
  };
  readonly share?: {
    readonly link?: string;
    readonly share_text?: string;
    readonly original_content_owner?: string;
  };
}

export interface MessengerConversation {
  readonly title: string;
  readonly thread_path: string;
  readonly participants: readonly MessengerParticipant[];
  readonly messages: readonly MessengerMessage[];
  readonly magic_words: readonly unknown[];
  readonly is_still_participant: boolean;
  readonly is_pending?: boolean | null;
  readonly joinable_mode?: {
    readonly mode?: string;
    readonly link?: string;
  };
  readonly image?: {
    readonly uri?: string;
    readonly creation_timestamp?: number;
  };
}

export interface ParsedConversationFile {
  readonly originalPage?: SyncRawItemDraft;
  readonly originalMessages?: readonly Record<string, unknown>[];
  readonly archivePath: string;
  readonly fileIndex: number;
  readonly conversation: MessengerConversation;
}

export interface NormalizedMessage {
  readonly originalPayload?: Record<string, unknown>;
  readonly originalPageLink?: SyncRawItemLink;
  readonly sourceMessageKey: string;
  readonly sourcePath: string;
  readonly threadPath: string;
  readonly threadTitle: string;
  readonly messageFileIndex: number;
  readonly messageIndexInFile: number;
  readonly sourceOrderKey: string;
  readonly senderRawName: string;
  readonly senderDisplayName: string;
  readonly occurredAt: Date;
  readonly rawContent: string;
  readonly normalizedContent: string;
  readonly normalizationSteps: readonly string[];
  readonly payload: MessengerMessage;
  readonly observation?: {
    readonly normalizationVersion: string;
    readonly signature: string;
    readonly payload: Record<string, unknown>;
    readonly pageLink: SyncRawItemLink;
  };
}

export interface ThreadAggregation {
  readonly threadPath: string;
  readonly threadTitle: string;
  readonly isPending: boolean | null;
  readonly isStillParticipant: boolean;
  readonly participants: readonly MessengerParticipant[];
  readonly messages: readonly NormalizedMessage[];
}

export interface MessengerArchiveDescriptor {
  readonly archivePath: string;
  readonly entries: readonly string[];
  readonly messageJsonPaths: readonly string[];
}
