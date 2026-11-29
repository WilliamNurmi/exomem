import { groupByToMap } from '../engine/grouping';
import { sha256Hex } from '../shared/hash';
import { HistoryMember } from './discovery';
import { Playback, readHistory } from './history';

export interface Observation {
  readonly account: string;
  readonly drop: string;
  readonly path: string;
  readonly index: number;
  readonly play: Playback;
}

export interface PlaySlot {
  readonly account: string;
  readonly group: string;
  readonly play: Playback;
  readonly witnesses: readonly Observation[];
  readonly basicAliases: readonly string[];
}

const keyOf = (...parts: readonly unknown[]) => sha256Hex(JSON.stringify(parts));
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function basicKey({ account, play }: Observation): string {
  return keyOf(
    'basic',
    account,
    play.type,
    play.end.slice(0, 16),
    play.title,
    play.creator,
    play.duration
  );
}

function eventKey(row: Observation): string {
  const { account, play } = row;
  if (play.precision === 'minute') return basicKey(row);
  return keyOf(
    'extended',
    account,
    play.type,
    play.end,
    play.uri ?? [play.title, play.creator, play.album]
  );
}

export const witnessKey = (witness: Pick<Observation, 'path' | 'index'>) =>
  witness.path + '#' + String(witness.index);

const recordedFieldCount = (play: Playback) =>
  Object.keys(play.attributes).length +
  [play.title, play.uri, play.creator, play.album].filter(Boolean).length;
const compareObservation = (a: Observation, b: Observation) =>
  recordedFieldCount(b.play) - recordedFieldCount(a.play) ||
  compare(JSON.stringify(a.play), JSON.stringify(b.play)) ||
  compare(witnessKey(a), witnessKey(b));

function mergeDrop(slots: Observation[][], rows: readonly Observation[]) {
  const available = new Set(slots);
  const ordered = [...rows].sort(compareObservation);
  // Match exact rows before consuming a possible match for a changed observation.
  const unmatched = ordered.filter((row) => {
    const exact = [...available].find((slot) =>
      slot.some((other) => JSON.stringify(other.play) === JSON.stringify(row.play))
    );
    if (!exact) return true;
    exact.push(row);
    available.delete(exact);
    return false;
  });
  unmatched.forEach((row) => {
    const remaining = [...available];
    if (remaining.length === 0) {
      slots.push([row]);
      return;
    }
    const slot =
      remaining.find((candidate) =>
        candidate.some((other) => other.play.duration === row.play.duration)
      ) ?? remaining[0];
    slot.push(row);
    available.delete(slot);
  });
  return slots;
}

function mergeObservations(group: string, rows: readonly Observation[]): PlaySlot[] {
  const drops = [...groupByToMap(rows, (row) => row.drop).values()].sort(
    (a, b) => b.length - a.length || compare(a[0].drop, b[0].drop)
  );
  return drops.reduce<Observation[][]>(mergeDrop, []).map((witnesses) => {
    const ranked = [...witnesses].sort(compareObservation);
    const first = ranked[0];
    const play: Playback = {
      ...first.play,
      title: ranked.find((row) => row.play.title != null)?.play.title ?? null,
      creator: ranked.find((row) => row.play.creator != null)?.play.creator ?? null,
      album: ranked.find((row) => row.play.album != null)?.play.album ?? null,
      attributes: Object.assign(
        {},
        ...ranked.map((row) => row.play.attributes).reverse()
      ) as Playback['attributes'],
    };
    return { account: first.account, group, play, witnesses, basicAliases: [] };
  });
}

export interface StoredIdentity {
  readonly group: string;
  readonly externalId: string;
  readonly witnesses: readonly string[];
}

function readObservations(members: readonly HistoryMember[]) {
  const usernames = new Map<string, string>();
  return members.flatMap((member) =>
    readHistory(member.content, member.family, member.name).map(({ username, play }, index) => {
      if (username) {
        const previous = usernames.get(member.account);
        if (previous && username !== previous)
          throw new Error(
            'Different Spotify usernames in one account folder. Put each account’s packages in its own stable folder.'
          );
        usernames.set(member.account, username);
      }
      return { account: member.account, drop: member.drop, path: member.sourcePath, index, play };
    })
  );
}

function groupSlots(observations: readonly Observation[]) {
  return [...groupByToMap(observations, eventKey)].flatMap(([group, rows]) =>
    mergeObservations(group, rows)
  );
}

interface BasicMatch {
  readonly row: Observation;
  readonly key: string;
  readonly candidates: readonly PlaySlot[];
}

// Each detailed play can account for one basic row per drop. Different drops may
// describe that same play with different credits or durations.
function matchBasicDrop(
  rows: readonly Observation[],
  candidates: ReadonlyMap<string, readonly PlaySlot[]>
) {
  const entries = rows
    .map((row) => {
      const key = basicKey(row);
      return { row, key, candidates: candidates.get(key) ?? [] };
    })
    .sort(
      (a, b) =>
        a.candidates.length - b.candidates.length ||
        compare(a.key, b.key) ||
        compare(witnessKey(a.row), witnessKey(b.row))
    );
  const assigned = new Map<PlaySlot, BasicMatch>();
  const claims = groupByToMap(
    entries.flatMap((entry) => entry.candidates.map((slot) => ({ slot, entry }))),
    (item) => witnessKey(item.slot.witnesses[0])
  );
  // An augmenting path preserves one-to-one matches when an updated catalog
  // credit gives a row more than one possible counterpart.
  function assign(entry: BasicMatch, seen: Set<PlaySlot>): boolean {
    return entry.candidates.some((slot) => {
      if (seen.has(slot)) return false;
      seen.add(slot);
      const previous = assigned.get(slot);
      if (previous && !assign(previous, seen)) return false;
      assigned.set(slot, entry);
      return true;
    });
  }
  const unmatched = entries.filter((entry) => !assign(entry, new Set())).map((entry) => entry.row);
  const matches = [...assigned].map(([slot, entry]) => ({
    slot,
    entry,
    ambiguous:
      entry.candidates.length > 1 || (claims.get(witnessKey(slot.witnesses[0]))?.length ?? 0) > 1,
  }));
  return { unmatched, matches };
}

function reconcileBasic(full: readonly PlaySlot[], basic: readonly Observation[]) {
  const indexed = [...full]
    .sort(
      (a, b) =>
        compare(a.group, b.group) || compare(witnessKey(a.witnesses[0]), witnessKey(b.witnesses[0]))
    )
    .flatMap((slot) => [...new Set(slot.witnesses.map(basicKey))].map((key) => ({ key, slot })));
  const candidates = new Map(
    [...groupByToMap(indexed, (item) => item.key)].map(([key, items]) => [
      key,
      items.map((item) => item.slot),
    ])
  );
  const drops = [...groupByToMap(basic, (row) => keyOf(row.account, row.drop)).values()].map(
    (rows) => matchBasicDrop(rows, candidates)
  );
  const matches = drops.flatMap((drop) => drop.matches);
  const bySlot = groupByToMap(matches, (match) => witnessKey(match.slot.witnesses[0]));
  const detailed = full.map((slot) => {
    const support = bySlot.get(witnessKey(slot.witnesses[0])) ?? [];
    return {
      ...slot,
      witnesses: [
        ...slot.witnesses,
        ...support.filter((m) => !m.ambiguous).map((m) => m.entry.row),
      ],
      basicAliases: [...new Set(support.map((m) => m.entry.key))].sort(),
    };
  });
  return {
    plays: [...detailed, ...groupSlots(drops.flatMap((drop) => drop.unmatched))],
    basicMatches: matches.filter((m) => !m.ambiguous).length,
    ambiguousBasic: matches.filter((m) => m.ambiguous).length,
  };
}

export function reconcileHistory(
  members: readonly HistoryMember[],
  stored: readonly StoredIdentity[]
) {
  const observations = readObservations(members);
  const full = groupSlots(observations.filter((row) => row.play.precision === 'instant'));
  const {
    plays: completed,
    basicMatches,
    ambiguousBasic,
  } = reconcileBasic(
    full,
    observations.filter((row) => row.play.precision === 'minute')
  );
  return {
    plays: retainIdentities(completed, stored),
    metrics: {
      basicMatches,
      ambiguousBasic,
      observations: observations.length,
      perAccount: [...groupByToMap(observations, (row) => row.account)].map(([account, rows]) => ({
        account,
        extendedRows: rows.filter((row) => row.play.precision === 'instant').length,
        basicRows: rows.filter((row) => row.play.precision === 'minute').length,
        playCount: completed.filter((s) => s.account === account).length,
      })),
      repeatedObservations: full.reduce((sum, s) => sum + s.witnesses.length - 1, 0),
      changedExtendedSlots: full.filter((s) =>
        s.witnesses.some((row) => JSON.stringify(row.play) !== JSON.stringify(s.witnesses[0].play))
      ).length,
    },
  };
}

function retainIdentities(slots: readonly PlaySlot[], stored: readonly StoredIdentity[]) {
  const byWitness = new Map(stored.flatMap((s) => s.witnesses.map((w) => [w, s] as const)));
  const byGroup = groupByToMap(stored, (s) => s.group);
  const reserved = new Set(stored.map((s) => s.externalId));
  const assigned = new Map<PlaySlot, string>();
  const used = new Set<string>();
  const assign = (slot: PlaySlot, previous?: StoredIdentity) => {
    if (previous && !used.has(previous.externalId) && !assigned.has(slot)) {
      used.add(previous.externalId);
      assigned.set(slot, previous.externalId);
    }
  };
  slots.forEach((slot) => {
    assign(
      slot,
      slot.witnesses
        .map((w) => byWitness.get(witnessKey(w)))
        .find((s) => s && !used.has(s.externalId) && s.group === slot.group)
    );
  });
  slots.forEach((slot) => {
    assign(
      slot,
      (byGroup.get(slot.group) ?? []).find((s) => !used.has(s.externalId))
    );
  });
  slots.forEach((slot) => {
    assign(
      slot,
      slot.basicAliases.flatMap((k) => byGroup.get(k) ?? []).find((s) => !used.has(s.externalId))
    );
  });
  const next = new Map<string, number>();
  return slots.map((slot) => {
    const previous = assigned.get(slot);
    if (previous) return { ...slot, externalId: previous };
    // Slots are monotonic within a collision group even when a basic ID survived promotion.
    let mutatingIndex = next.get(slot.group) ?? 0;
    const id = () => 'play:' + slot.group + ':' + String(mutatingIndex);
    while (reserved.has(id())) mutatingIndex++;
    next.set(slot.group, mutatingIndex + 1);
    return { ...slot, externalId: id() };
  });
}
