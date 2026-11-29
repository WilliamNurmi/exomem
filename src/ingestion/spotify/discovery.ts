import { readFile } from 'node:fs/promises';
import { basename, dirname, relative, sep } from 'node:path';

import { resolveExportFiles } from '../chat-exports/files';
import { SyncRawItemDraft } from '../engine';
import { groupByToMap } from '../engine/grouping';
import { sha256Hex } from '../shared/hash';
import { listZipEntries, readZipBinaryFile } from '../shared/zip-archive';
import { Family, historyFamily } from './history';

export const RAW_TYPE = 'spotify_history_member';

export interface HistoryMember {
  readonly account: string;
  readonly label: string | null;
  readonly drop: string;
  readonly family: Family;
  readonly name: string;
  readonly content: string;
  readonly sourcePath: string;
  readonly hash: string;
}

const packageDirectory = /^(?:Spotify (?:Extended Streaming History|Account Data)|MyData)$/iu;

function accountLabel(root: string, path: string): string | null {
  const parts = relative(root, path).split(sep);
  return parts.length === 1 || packageDirectory.test(parts[0]) ? null : parts[0];
}

function decodeMember(bytes: Buffer, name: string): string {
  try {
    // Keep the BOM in raw storage. Parsing removes it after the byte hash is taken.
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new Error(`Invalid UTF-8 in ${name}. Supply the original Spotify history file.`);
  }
}

interface InputMember {
  readonly name: string;
  readonly content: string;
  readonly family: Family;
}

function makeDrop(label: string | null, items: readonly InputMember[]): HistoryMember[] {
  const account = sha256Hex(JSON.stringify(label === null ? [] : [label]));
  const members = items.map((item) => ({ ...item, hash: sha256Hex(item.content) }));
  const drop = sha256Hex(
    JSON.stringify(members.map((member) => [member.family, member.hash].join('/')).sort())
  );
  // Identical shards inside one package still contribute their full multiplicity.
  const occurrences = new Map<string, number>();
  return members.map((member) => {
    const prefix = [account, drop, member.family, member.hash].join('/');
    const occurrence = occurrences.get(prefix) ?? 0;
    occurrences.set(prefix, occurrence + 1);
    return { ...member, account, label, drop, sourcePath: prefix + '/' + String(occurrence) };
  });
}

async function readDrop(
  label: string | null,
  paths: readonly string[],
  readBytes: (path: string) => Promise<Buffer>
) {
  const members = await Promise.all(
    paths.flatMap((path) => {
      const name = basename(path);
      const family = historyFamily(name);
      if (!family) return [];
      return [
        readBytes(path).then((bytes) => ({ name, family, content: decodeMember(bytes, name) })),
      ];
    })
  );
  return makeDrop(label, members);
}

export async function discoverHistory(root: string): Promise<HistoryMember[]> {
  const isZip = (path: string) => /\.zip$/iu.test(path);
  const files = await resolveExportFiles(
    root,
    (path) => isZip(path) || historyFamily(basename(path)) !== undefined,
    'expected a Spotify history ZIP or extracted streaming history JSON'
  );
  const loose = groupByToMap(
    files.filter((path) => !isZip(path)),
    dirname
  );
  const directories = await Promise.all(
    Array.from(loose.values(), (paths) =>
      readDrop(accountLabel(root, paths[0]), paths, (path) => readFile(path))
    )
  );
  const archives = await Promise.all(
    files.filter(isZip).map(async (archive) => {
      const entries = (await listZipEntries(archive)).filter(
        (entry) => !entry.startsWith('__MACOSX/')
      );
      return readDrop(accountLabel(root, archive), entries, (path) =>
        readZipBinaryFile(archive, path)
      );
    })
  );
  const members = [...directories, ...archives].flat();
  if (members.length === 0)
    throw new Error(
      'No Spotify streaming history found. Supply an Extended Streaming History or Account Data ZIP or its extracted history JSON.'
    );
  return [...new Map(members.map((member) => [member.sourcePath, member])).values()];
}

export const rawDraft = (member: HistoryMember): SyncRawItemDraft => ({
  rawTypeKey: RAW_TYPE,
  sourcePath: member.sourcePath,
  sha256: member.hash,
  textPayload: member.content,
  mimeType: 'application/json',
  fileSizeBytes: Buffer.byteLength(member.content),
  metadata: {
    account: member.account,
    label: member.label,
    drop: member.drop,
    family: member.family,
    name: member.name,
  },
});
