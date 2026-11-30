export interface ChatHistory {
  readonly chats: readonly { readonly key: string; readonly title: string }[];
  readonly labels: ReadonlyMap<string, string>;
  readonly members: readonly { readonly chat: string; readonly handle: string }[];
  readonly events: readonly {
    readonly id: string;
    readonly kind: string;
    readonly sender?: string;
    readonly chat: string;
    readonly chats?: readonly string[];
    readonly at: Date | null;
    readonly text: string;
  }[];
}

type ChatEvent = ChatHistory['events'][number];

export const eventChatKeys = ({ chat, chats }: Pick<ChatEvent, 'chat' | 'chats'>) =>
  chats?.length ? chats : [chat];

export const senderMemberships = (event: ChatEvent) => {
  const handle = event.sender;
  return handle ? eventChatKeys(event).map((chat) => ({ chat, handle })) : [];
};

export interface ChatSource {
  readonly owner: string;
  readonly transcript: string;
  readonly eventTypes: readonly string[];
  readonly normalizationVersion: string;
  readonly compareSameTimeEvents?: (leftId: string, rightId: string) => number;
}
