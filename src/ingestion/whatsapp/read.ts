import { quotedStanzas, receiptReactions } from './message-fields';
import { DatabaseSync } from 'node:sqlite';
import { groupByKey } from '../engine/grouping';
import { sha256Hex } from '../shared/hash';
import { mediaPaths, readDatabase, Snapshot } from './snapshot';
import {
  appleDate,
  Chat,
  Event,
  jidString,
  Member,
  messageId,
  number,
  OWNER,
  Row,
  rows,
  string,
} from './sqlite';

const CHAT_DB = 'ChatStorage.sqlite';
const knownTypes: Readonly<Record<number, string | undefined>> = {
  1: 'Photo',
  2: 'Video',
  3: 'Voice or audio message',
  4: 'Contact card',
  5: 'Location',
  6: 'Chat event',
  7: 'Link',
  8: 'Document',
  14: 'Deleted message',
  15: 'Sticker',
};

const contactNames = (db: DatabaseSync): ReadonlyMap<string, string> =>
  new Map(
    rows(
      db,
      'ZWAADDRESSBOOKCONTACT',
      ['ZWHATSAPPID'],
      ['ZFULLNAME', 'ZGIVENNAME', 'ZBUSINESSNAME', 'ZLID']
    ).flatMap((row) => {
      const name =
        string(row, 'ZFULLNAME') ?? string(row, 'ZBUSINESSNAME') ?? string(row, 'ZGIVENNAME');
      if (!name) return [];
      return [string(row, 'ZWHATSAPPID'), string(row, 'ZLID')].flatMap((id, index) =>
        id ? [[index === 1 && /^\d+$/u.test(id) ? id + '@lid' : jidString(id), name] as const] : []
      );
    })
  );

const attachment = (
  snapshot: Snapshot,
  media: Row,
  field: string,
  role: string
): Event['attachments'] => {
  const path = string(media, field);
  if (!path) return [];
  const file = mediaPaths(path)
    .map((candidate) => snapshot.files.get(candidate))
    .find((candidate) => candidate !== undefined);
  return [{ path, file, role }];
};

const messageRows = (db: DatabaseSync) =>
  rows(
    db,
    'ZWAMESSAGE',
    ['Z_PK', 'ZCHATSESSION', 'ZISFROMME', 'ZMESSAGEDATE', 'ZSTANZAID', 'ZTEXT', 'ZMESSAGETYPE'],
    [
      'ZGROUPMEMBER',
      'ZFROMJID',
      'ZPUSHNAME',
      'ZPARENTMESSAGE',
      'ZSTARRED',
      'ZGROUPEVENTTYPE',
      'ZMESSAGESTATUS',
    ]
  );

const mediaItems = (db: DatabaseSync) =>
  groupByKey(
    rows(
      db,
      'ZWAMEDIAITEM',
      ['ZMESSAGE'],
      [
        'ZMEDIALOCALPATH',
        'ZTHUMBNAILLOCALPATH',
        'ZXMPPTHUMBPATH',
        'ZTITLE',
        'ZVCARDNAME',
        'ZVCARDSTRING',
        'ZLATITUDE',
        'ZLONGITUDE',
        'ZMETADATA',
        'ZMOVIEDURATION',
      ],
      true
    ),
    (row) => String(row.ZMESSAGE)
  );

const linkPreviews = (db: DatabaseSync) =>
  groupByKey(
    rows(
      db,
      'ZWAMESSAGEDATAITEM',
      ['ZMESSAGE'],
      ['ZTITLE', 'ZSUMMARY', 'ZCONTENT1', 'ZCONTENT2', 'ZMATCHEDTEXT', 'ZTHUMBNAILPATH'],
      true
    ),
    (item) => String(item.ZMESSAGE)
  );

const messageAttachments = (
  snapshot: Snapshot,
  media: readonly Row[],
  previews: readonly Row[]
) => {
  const candidates = [
    ...media.flatMap((item) => [
      ...attachment(snapshot, item, 'ZMEDIALOCALPATH', 'attachment'),
      ...attachment(snapshot, item, 'ZTHUMBNAILLOCALPATH', 'thumbnail'),
      ...attachment(snapshot, item, 'ZXMPPTHUMBPATH', 'thumbnail'),
    ]),
    ...previews.flatMap((item) => attachment(snapshot, item, 'ZTHUMBNAILPATH', 'thumbnail')),
  ];
  return [
    ...new Map(candidates.map((item) => [JSON.stringify([item.role, item.path]), item])).values(),
  ];
};

const messageText = (row: Row, type: number, media: readonly Row[], previews: readonly Row[]) => {
  const captions = media.flatMap((m) => [
    string(m, 'ZTITLE'),
    string(m, 'ZVCARDNAME'),
    type === 4 ? string(m, 'ZVCARDSTRING') : undefined,
    type === 5 && number(m, 'ZLATITUDE') !== undefined
      ? [number(m, 'ZLATITUDE'), number(m, 'ZLONGITUDE')].join(', ')
      : undefined,
  ]);
  const links = previews.flatMap((item) => [
    string(item, 'ZTITLE'),
    string(item, 'ZSUMMARY'),
    string(item, 'ZMATCHEDTEXT'),
    string(item, 'ZCONTENT1'),
    string(item, 'ZCONTENT2'),
  ]);
  return (
    [
      ...new Set([string(row, 'ZTEXT'), ...captions, ...links].filter((t): t is string => !!t)),
    ].join('\n') ||
    (knownTypes[type] ?? `WhatsApp message (type ${type})`)
  );
};

function fallbackMessageId(
  chat: string,
  fields: readonly unknown[],
  occurrences: Map<string, number>
) {
  const key = 'fallback:' + sha256Hex(JSON.stringify(fields));
  const originalId = messageId(chat, key);
  const occurrence = occurrences.get(originalId) ?? 0;
  occurrences.set(originalId, occurrence + 1);
  return occurrence === 0 ? originalId : messageId(chat, key + ':' + occurrence);
}

const readChats = (db: DatabaseSync, snapshot: Snapshot, names: ReadonlyMap<string, string>) => {
  const chatRows = rows(
    db,
    'ZWACHATSESSION',
    ['Z_PK', 'ZCONTACTJID'],
    ['ZPARTNERNAME', 'ZGROUPINFO']
  );
  const chatByPk = new Map(chatRows.map((row) => [row.Z_PK, row]));
  const memberRows = rows(
    db,
    'ZWAGROUPMEMBER',
    ['Z_PK', 'ZMEMBERJID'],
    ['ZCONTACTNAME', 'ZCHATSESSION', 'ZISACTIVE'],
    true
  );
  const memberByPk = new Map(memberRows.map((row) => [row.Z_PK, row]));
  const labels = new Map(names);
  const remember = (id: string | undefined, name: string | undefined) => {
    if (id && name && !labels.has(id)) labels.set(id, name);
  };
  memberRows.forEach((row) => {
    remember(string(row, 'ZMEMBERJID'), string(row, 'ZCONTACTNAME'));
  });
  chatRows.forEach((row) => {
    remember(string(row, 'ZCONTACTJID'), string(row, 'ZPARTNERNAME'));
  });
  rows(db, 'ZWAPROFILEPUSHNAME', ['ZJID', 'ZPUSHNAME'], [], true).forEach((row) => {
    remember(string(row, 'ZJID'), string(row, 'ZPUSHNAME'));
  });
  const chats = chatRows.map<Chat>((row) => {
    const key = string(row, 'ZCONTACTJID');
    if (!key) throw new Error('WhatsApp chat is missing its native chat identifier.');
    return { key, title: string(row, 'ZPARTNERNAME') ?? labels.get(key) ?? key };
  });
  const members = memberRows.flatMap<Member>((row) => {
    const chat = string(chatByPk.get(row.ZCHATSESSION), 'ZCONTACTJID');
    const jid = string(row, 'ZMEMBERJID');
    return chat && jid ? [{ chat, jid, active: number(row, 'ZISACTIVE') }] : [];
  });
  const messages = [...messageRows(db)].sort((a, b) => Number(a.Z_PK) - Number(b.Z_PK));
  const fallbackOccurrences = new Map<string, number>();
  const receipts = new Map(
    rows(db, 'ZWAMESSAGEINFO', ['ZMESSAGE', 'ZRECEIPTINFO'], [], true).map((r) => [
      r.ZMESSAGE,
      receiptReactions(r.ZRECEIPTINFO),
    ])
  );
  const nativeKeys = new Set(messages.map((r) => JSON.stringify([r.ZCHATSESSION, r.ZSTANZAID])));
  const messageByPk = new Map(messages.map((row) => [row.Z_PK, row]));
  const mediaByMessage = mediaItems(db);
  const previews = linkPreviews(db);
  const events = messages.map<Event>((row) => {
    const chat = string(chatByPk.get(row.ZCHATSESSION), 'ZCONTACTJID');
    if (!chat)
      throw new Error(
        'A WhatsApp message has no corresponding chat. Check that its SQLite sidecars were staged.'
      );
    const media = mediaByMessage[String(row.Z_PK)] ?? [];
    const sender =
      row.ZISFROMME === 1
        ? OWNER
        : (string(memberByPk.get(row.ZGROUPMEMBER), 'ZMEMBERJID') ??
          (string(row, 'ZFROMJID') !== chat ? string(row, 'ZFROMJID') : undefined) ??
          (chat.endsWith('@g.us') ? undefined : chat));
    remember(sender, string(row, 'ZPUSHNAME'));
    const at = appleDate(number(row, 'ZMESSAGEDATE'));
    const type = number(row, 'ZMESSAGETYPE') ?? 0;
    const messagePreviews = previews[String(row.Z_PK)] ?? [];
    const attachments = messageAttachments(snapshot, media, messagePreviews);
    const text = messageText(row, type, media, messagePreviews);
    const stanza = string(row, 'ZSTANZAID');
    // A source row without a stanza ID has no reliable cross-backup identifier beyond its observable content.
    const id = stanza
      ? messageId(chat, stanza)
      : fallbackMessageId(
          chat,
          [sender, at, type, text, attachments.map((a) => a.path)],
          fallbackOccurrences
        );
    const quoted = [...new Set(media.flatMap((m) => quotedStanzas(m.ZMETADATA)))].filter(
      (id) => id !== stanza
    );
    const resolved = quoted.filter((id) => nativeKeys.has(JSON.stringify([row.ZCHATSESSION, id])));
    const parentRow = messageByPk.get(row.ZPARENTMESSAGE);
    const parent =
      (parentRow?.ZCHATSESSION === row.ZCHATSESSION ? string(parentRow, 'ZSTANZAID') : undefined) ??
      (resolved.length === 1 ? resolved[0] : quoted.length === 1 ? quoted[0] : undefined);
    return {
      kind: 'whatsapp_message',
      id,
      chat,
      sender,
      at,
      text,
      database: CHAT_DB,
      rowKey: String(row.Z_PK),
      attachments,
      receipt: receipts.get(row.Z_PK),
      targetParts: [
        ...(string(row, 'ZTEXT') ? ['text'] : []),
        ...attachments.filter((a) => a.role === 'attachment').map((a) => a.path),
        ...(media.length && !attachments.length && type !== 14 ? ['media'] : []),
      ],
      parent: parent ? messageId(chat, parent) : undefined,
      metadata: {
        stanza_id: stanza,
        message_type: type,
        from_me: row.ZISFROMME === 1,
        starred: row.ZSTARRED === 1,
        group_event_type: row.ZGROUPEVENTTYPE,
        message_status: row.ZMESSAGESTATUS,
      },
    };
  });
  return { chats, members, events, labels };
};

const CALL_DB = 'CallHistory.sqlite';
const readCalls = (db: DatabaseSync) => {
  const aggregates = new Map(
    rows(db, 'ZWAAGGREGATECALLEVENT', ['Z_PK'], ['ZINCOMING', 'ZMISSED', 'ZVIDEO'], true).map(
      (row) => [row.Z_PK, row]
    )
  );
  const participants = groupByKey(
    rows(db, 'ZWACDCALLEVENTPARTICIPANT', ['Z1PARTICIPANTS', 'ZJIDSTRING'], [], true),
    (row) => String(row.Z1PARTICIPANTS)
  );
  return rows(
    db,
    'ZWACDCALLEVENT',
    ['Z_PK', 'ZCALLIDSTRING', 'ZDATE'],
    ['ZGROUPJIDSTRING', 'ZGROUPCALLCREATORUSERJIDSTRING', 'Z1CALLEVENTS', 'ZDURATION', 'ZOUTCOME']
  ).map<Event>((row) => {
    const call = aggregates.get(row.Z1CALLEVENTS);
    const jids = (participants[String(row.Z_PK)] ?? []).flatMap(
      (p) => string(p, 'ZJIDSTRING') ?? []
    );
    const chat =
      string(row, 'ZGROUPJIDSTRING') ??
      jids.find((jid) => jid.length > 0) ??
      string(row, 'ZGROUPCALLCREATORUSERJIDSTRING') ??
      'whatsapp:calls';
    const id = string(row, 'ZCALLIDSTRING');
    if (!id) throw new Error('WhatsApp call is missing its native call ID.');
    return {
      kind: 'whatsapp_call',
      id,
      chat,
      at: appleDate(number(row, 'ZDATE')),
      sender:
        call?.ZINCOMING === 0
          ? OWNER
          : (string(row, 'ZGROUPCALLCREATORUSERJIDSTRING') ?? jids.find((jid) => jid.length > 0)),
      text: [
        call?.ZMISSED === 1 ? 'Missed' : call?.ZINCOMING === 1 ? 'Incoming' : 'Outgoing',
        call?.ZVIDEO === 1 ? 'video call' : 'voice call',
      ].join(' '),
      database: CALL_DB,
      rowKey: String(row.Z_PK),
      attachments: [],
      metadata: {
        call_id: id,
        duration_seconds: row.ZDURATION,
        outcome: row.ZOUTCOME,
        participants: jids,
      },
    };
  });
};
const STATUS_DB = 'statusDB/Status.sqlite';
const readStatuses = (db: DatabaseSync) =>
  rows(
    db,
    'status',
    ['row_id', 'uuid', 'sender_user_jid', 'timestamp', 'text_data'],
    ['type'],
    true
  ).map<Event>((row) => {
    const id = string(row, 'uuid');
    if (!id) throw new Error('WhatsApp status is missing its native identifier.');
    return {
      kind: 'whatsapp_status',
      id,
      chat: 'status@broadcast',
      sender: string(row, 'sender_user_jid'),
      at: appleDate(number(row, 'timestamp')),
      text: string(row, 'text_data') ?? 'WhatsApp status',
      database: STATUS_DB,
      rowKey: String(row.row_id),
      attachments: [],
      metadata: { status_type: row.type },
    };
  });

export const readWhatsAppHistory = async (snapshot: Snapshot) => {
  const names =
    (await readDatabase(snapshot, 'ContactsV2.sqlite', contactNames)) ?? new Map<string, string>();
  const history = await readDatabase(snapshot, CHAT_DB, (db) => readChats(db, snapshot, names));
  if (!history) throw new Error('The WhatsApp snapshot is missing ChatStorage.sqlite.');
  const calls = (await readDatabase(snapshot, CALL_DB, readCalls)) ?? [];
  const statuses = (await readDatabase(snapshot, STATUS_DB, readStatuses)) ?? [];
  const events = [...history.events, ...calls, ...statuses];
  const chats = new Map(history.chats.map((c) => [c.key, c]));
  events.forEach((e) => {
    if (!chats.has(e.chat))
      chats.set(e.chat, { key: e.chat, title: history.labels.get(e.chat) ?? e.chat });
  });
  const associations =
    (await readDatabase(snapshot, 'ExtChatDB/ExtChatDatabase.sqlite', (db) =>
      rows(
        db,
        'message_parent_association',
        ['chat_jid', 'stanza_id', 'parent_stanza_id', 'type'],
        [],
        true
      ).flatMap((row) => {
        const chat = string(row, 'chat_jid'),
          child = string(row, 'stanza_id'),
          parent = string(row, 'parent_stanza_id');
        return chat && child && parent
          ? [
              {
                from: messageId(chat, child),
                to: messageId(chat, parent),
                type: number(row, 'type'),
              },
            ]
          : [];
      })
    )) ?? [];
  return {
    events,
    chats: [...chats.values()],
    labels: history.labels,
    members: history.members,
    associations,
  };
};
export type History = Awaited<ReturnType<typeof readWhatsAppHistory>>;
