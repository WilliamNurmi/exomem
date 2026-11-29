import { nativeReferences } from '../chat-history/references';
import type { PrismaClient } from '@prisma/client';
import type { SyncRelationDraft } from '../engine';
import type { History } from './read';

export const RELATIONS = ['reply_to', 'whatsapp_parent'];
const relation = (
  from: string,
  to: string,
  key: string,
  metadata: Record<string, unknown>
): SyncRelationDraft => ({
  fromRecordTypeKey: 'whatsapp_message',
  fromExternalId: from,
  toRecordTypeKey: 'whatsapp_message',
  toExternalId: to,
  relationTypeKey: key,
  metadata,
});

export const readMessageRelations = async (
  prisma: PrismaClient,
  sourceId: string,
  history: History
) => {
  const incoming = [
    ...history.events.flatMap((event) =>
      event.parent ? [relation(event.id, event.parent, 'reply_to', {})] : []
    ),
    ...history.associations.map((edge) =>
      relation(edge.from, edge.to, 'whatsapp_parent', { association_type: edge.type })
    ),
  ];
  return nativeReferences(prisma, sourceId, 'whatsapp_message', RELATIONS, incoming);
};
