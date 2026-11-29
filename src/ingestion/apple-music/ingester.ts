import { PrismaClient } from '@prisma/client';

import { getSourceDefinition } from '../../sources/registry';
import { IngestionRunContext } from '../core/types';
import { alignDailyTrackIds, reconcileDaily } from './daily';
import { activitySlots } from './activity-slots';
import { allEvidence, discoverMembers, rawType } from './files';
import { catalogLookup, keyText, readCompanion, Witness } from './companions';
import { SyncRecordDraft, syncRecordIdentityKey } from '../engine';
import { listeningHistoryIngestor } from '../listening-history/ingester';
import { groupByToMap } from '../engine/grouping';
import { sha256Hex } from '../shared/hash';
import { VectorizationService } from '../vectorization';
import { Observation, readActivity, readLibrary, recordTypes } from './history';

const source = getSourceDefinition('apple_music');
const normalization = 'apple_music_history_v2';

function recordFor(observation: Observation, paths: readonly string[]): SyncRecordDraft {
  const { title, artist, album, recordTypeKey, externalId, modality } = observation;
  const catalog = [title, artist, album].filter(Boolean).join(' — ');
  const bodyText = observationText(observation, catalog);
  return {
    recordTypeKey,
    externalId,
    collectionKey: source.key,
    modality,
    occurredAt: observation.occurredAt ? new Date(observation.occurredAt) : null,
    sourceOrderKey: [observation.occurredAt ?? '', externalId].join('/'),
    metadata: {},
    contentSignature: sha256Hex(JSON.stringify([normalization, observation])),
    version: {
      title,
      bodyText,
      durationMs: observation.durationMs,
      startAt: observation.startAt ? new Date(observation.startAt) : null,
      endAt: observation.endAt ? new Date(observation.endAt) : null,
      metadata: { normalization_version: normalization, artist, album, ...observation.metadata },
    },
    rawItemLinks: [...new Set(paths)].map((sourcePath) => ({
      sourcePath,
      rawTypeKey: rawType,
      derivationTypeKey: recordTypeKey,
    })),
  };
}

function observationText(play: Observation, catalog: string) {
  if (play.recordTypeKey === 'apple_music_report_summary') {
    const fields = play.metadata.reported_fields;
    if (!fields || typeof fields !== 'object') return catalog;
    return [
      catalog,
      ...Object.entries(fields).map(([key, value]) => key + ': ' + String(value)),
    ].join('\n');
  }
  if (play.recordTypeKey === 'apple_music_library_play_summary')
    return catalog + '\nLibrary play count: ' + String(play.metadata.play_count);
  if (play.recordTypeKey === 'apple_music_daily_track_summary') {
    const hours = play.metadata.hours;
    const hourText =
      Array.isArray(hours) && hours.length ? ' Reported hours: ' + hours.join(', ') + '.' : '';
    return (
      catalog +
      '\n' +
      String(play.metadata.date_played) +
      (play.metadata.count_basis === 'partial_overlap'
        ? ' overlapping daily reports support at least '
        : ' daily total: ') +
      String(play.metadata.play_count ?? 'unknown') +
      ' plays.' +
      hourText +
      ' Detailed playback segments matched: ' +
      String(play.metadata.detailed_segments) +
      '. The daily total includes overlapping activity.'
    );
  }
  if (play.recordTypeKey === 'apple_music_account_track_summary')
    return (
      catalog +
      '\nApple account track summary. Reported play count: ' +
      String(play.metadata.play_count ?? 'unknown') +
      '.'
    );
  return catalog;
}

function dayTrackKey(day: string, track: string) {
  return JSON.stringify([day, keyText(track)]);
}

function withCoverage(rows: readonly Witness[]) {
  const summaries = rows.filter(
    (row) => row.observation.recordTypeKey === 'apple_music_daily_track_summary'
  );
  const dailyIndex = (field: (p: Observation) => string) =>
    groupByToMap(summaries, ({ observation: p }) =>
      dayTrackKey(String(p.metadata.date_played), field(p))
    );
  const byDayTitle = dailyIndex((p) => p.title);
  const byDayId = dailyIndex((p) => String(p.metadata.item_id));
  const links = rows.flatMap((row) => {
    const play = row.observation;
    const time = play.startAt ?? play.occurredAt;
    if (play.recordTypeKey !== 'music_track_play' || !time) return [];
    const day = time.slice(0, 10);
    const hour = Number(time.slice(11, 13));
    const exact = play.metadata.item_id
      ? (byDayId.get(dayTrackKey(day, String(play.metadata.item_id))) ?? [])
      : [];
    const candidates = exact.length
      ? exact
      : (byDayTitle.get(dayTrackKey(day, play.title)) ?? []).filter(
          ({ observation: summary }) =>
            !(play.metadata.item_id && summary.metadata.item_id) &&
            play.artist &&
            summary.artist &&
            keyText(play.artist) === keyText(summary.artist) &&
            (!play.album || !summary.album || keyText(play.album) === keyText(summary.album))
        );
    const inPeriod = candidates.filter(({ observation: summary }) => {
      const hours = summary.metadata.hours;
      return (
        summary.metadata.hours_complete !== true || !Array.isArray(hours) || hours.includes(hour)
      );
    });
    return inPeriod.length === 1
      ? [{ id: inPeriod[0].observation.externalId, paths: row.paths }]
      : [];
  });
  const bySummary = groupByToMap(links, (link) => link.id);
  return rows.map((row) => {
    const summary = row.observation;
    if (summary.recordTypeKey !== 'apple_music_daily_track_summary') return row;
    const matches = bySummary.get(summary.externalId) ?? [];
    return {
      observation: {
        ...summary,
        metadata: { ...summary.metadata, detailed_segments: matches.length },
      },
      paths: [...new Set([...row.paths, ...matches.flatMap((match) => match.paths)])],
    };
  });
}

async function loadBundle(root: string, context: IngestionRunContext) {
  const incoming = await discoverMembers(root);
  const members = await allEvidence(context, incoming);
  const companions = members
    .filter((m) => m.kind !== 'activity' && m.kind !== 'library')
    .map(readCompanion);
  const enrich = catalogLookup(companions.flatMap((c) => c.catalog));
  const history = members
    .filter((m) => m.kind === 'activity' || m.kind === 'library')
    .map((member) => ({
      ...(member.kind === 'activity'
        ? readActivity(member.textPayload)
        : readLibrary(member.textPayload)),
      path: member.sourcePath,
    }));
  const witnesses = [
    ...history.flatMap((drop) =>
      drop.observations.map((observation) => ({ observation, paths: [drop.path] }))
    ),
    ...alignDailyTrackIds(companions.flatMap((c) => c.witnesses)),
  ];
  const groups = groupByToMap(witnesses, ({ observation }) =>
    syncRecordIdentityKey({ ...observation, externalId: observation.externalId.split('/')[0] })
  );
  const reconciledGroups = [...groups.values()].flatMap((group) =>
    group[0].observation.externalId.includes('/') ? activitySlots(group) : [group]
  );
  const chosen = reconciledGroups.map((group) => {
    if (group[0].observation.recordTypeKey === 'apple_music_daily_track_summary')
      return enrich(reconcileDaily(group));
    // For equally complete observations prefer the later drop. All contributing raw files stay linked.
    const best = group.reduce((prior, current) =>
      completeness(current.observation) >= completeness(prior.observation) ? current : prior
    );
    return enrich({
      observation:
        best.observation.recordTypeKey === 'music_track_play'
          ? mergePlayFields(best.observation, group)
          : best.observation,
      paths: [...new Set(group.flatMap((row) => row.paths))],
    });
  });
  const records = withCoverage(chosen).map(({ observation, paths }) =>
    recordFor(observation, paths)
  );
  return {
    records,
    rawItems: members,
    metrics: {
      exports: incoming.length,
      retainedExports: members.length - incoming.length,
      plays: records.filter((r) => r.recordTypeKey === 'music_track_play').length,
      librarySummaries: records.filter(
        (r) => r.recordTypeKey === 'apple_music_library_play_summary'
      ).length,
      dailySummaries: records.filter((r) => r.recordTypeKey === 'apple_music_daily_track_summary')
        .length,
      accountSummaries: records.filter(
        (r) => r.recordTypeKey === 'apple_music_account_track_summary'
      ).length,
      reportSummaries: records.filter((r) => r.recordTypeKey === 'apple_music_report_summary')
        .length,
      ignoredActivityRows: history.reduce((count, drop) => count + drop.ignoredActivityRows, 0),
    },
  };
}

function completeness(play: Observation) {
  return [play.artist, play.album, play.startAt, play.endAt, play.durationMs].filter(
    (value) => value !== null
  ).length;
}

function mergePlayFields(preferred: Observation, group: readonly Witness[]): Observation {
  if (group.length === 1) return preferred;
  const compatible = group
    .map(({ observation }) => observation)
    .filter(
      (play) =>
        ['title', 'artist', 'album'].every((field) => {
          const key = field as 'title' | 'artist' | 'album';
          const a = preferred[key],
            b = play[key];
          return (
            !a ||
            !b ||
            a === 'Unidentified Apple Music play' ||
            b === 'Unidentified Apple Music play' ||
            keyText(a) === keyText(b)
          );
        }) &&
        (!preferred.metadata.item_id ||
          !play.metadata.item_id ||
          preferred.metadata.item_id === play.metadata.item_id)
    );
  const unique = <T>(values: readonly (T | null | undefined)[]) => {
    const present = [...new Set(values.filter((value): value is T => value != null))];
    return present.length === 1 ? present[0] : null;
  };
  const fill = <K extends 'artist' | 'album' | 'startAt' | 'endAt' | 'durationMs'>(key: K) =>
    preferred[key] ?? unique(compatible.map((play) => play[key]));
  const startAt = fill('startAt'),
    endAt = fill('endAt');
  return {
    ...preferred,
    title:
      preferred.title === 'Unidentified Apple Music play'
        ? (unique(compatible.map((play) => (play.title === preferred.title ? null : play.title))) ??
          preferred.title)
        : preferred.title,
    artist: fill('artist'),
    album: fill('album'),
    startAt,
    endAt,
    occurredAt: endAt ?? startAt ?? preferred.occurredAt,
    durationMs: fill('durationMs'),
    metadata: Object.fromEntries(
      Object.entries(preferred.metadata).map(([field, value]) => [
        field,
        value ?? unique(compatible.map((play) => play.metadata[field])),
      ])
    ),
  };
}

export const appleMusicIngestor = (
  service: VectorizationService,
  createClient: () => PrismaClient
) =>
  listeningHistoryIngestor(
    {
      source,
      recordTypes,
      rawType,
      ingesterKey: 'apple_music_listening_history',
      ingesterVersion: '2.0.0',
      chunkingVersion: 'apple_music_catalog_v1',
      staleRecords: 'soft-delete',
      load: loadBundle,
    },
    service,
    createClient
  );
