import { groupByToMap } from '../engine/grouping';
import { sha256Hex } from '../shared/hash';
import { breakdownFields, keyText, Witness } from './companions';

export function alignDailyTrackIds(rows: readonly Witness[]): Witness[] {
  const daily = rows.filter(
    ({ observation }) => observation.recordTypeKey === 'apple_music_daily_track_summary'
  );
  const creditKey = ({ observation: play }: Witness) =>
    JSON.stringify([
      play.metadata.date_played,
      keyText(play.title),
      play.artist && keyText(play.artist),
    ]);
  const identified = groupByToMap(
    daily.filter((row) => row.observation.metadata.item_id),
    creditKey
  );
  const matched = daily.map((row) => {
    const play = row.observation;
    if (play.metadata.item_id || !play.artist) return row;
    const candidates = (identified.get(creditKey(row)) ?? []).filter(
      ({ observation }) =>
        !play.album || !observation.album || keyText(play.album) === keyText(observation.album)
    );
    const candidateIds = (options: readonly Witness[]) =>
      new Set(options.map(({ observation }) => observation.metadata.item_id));
    const plausible =
      candidateIds(candidates).size <= 1
        ? candidates
        : candidates.filter((other) => overlaps(row, other));
    if (candidateIds(plausible).size !== 1) return row;
    return {
      ...row,
      observation: {
        ...play,
        metadata: { ...play.metadata, item_id: plausible[0].observation.metadata.item_id },
      },
    };
  });
  const grouped = groupByToMap(matched, ({ observation }) =>
    JSON.stringify([
      observation.metadata.date_played,
      observation.metadata.item_id ?? observation.externalId,
    ])
  );
  // Keep the identity from the first retained drop, whichever identifier it supplied.
  // Distinct identified tracks can share a former title-only key. Give that
  // key to at most one group and reserve unresolved keys for their original observations.
  const mutatingUsed = new Set(
    matched
      .filter((row) => !row.observation.metadata.item_id)
      .map((row) => row.observation.externalId)
  );
  const aligned = [...grouped.values()].flatMap((group) => {
    const first = group[0].observation;
    const externalId =
      first.metadata.item_id && mutatingUsed.has(first.externalId)
        ? sha256Hex(JSON.stringify([first.metadata.date_played, first.metadata.item_id]))
        : first.externalId;
    mutatingUsed.add(externalId);
    return group.map((row) => ({
      ...row,
      observation: { ...row.observation, externalId },
    }));
  });
  return [
    ...rows.filter(
      ({ observation }) => observation.recordTypeKey !== 'apple_music_daily_track_summary'
    ),
    ...aligned,
  ];
}

function hours(row: Witness): readonly number[] {
  const value = row.observation.metadata.hours;
  return Array.isArray(value) ? (value as readonly number[]) : [];
}

function scopedHours(row: Witness): readonly number[] {
  return row.observation.metadata.hours_complete === false ? [] : hours(row);
}

function overlaps(left: Witness, right: Witness) {
  if (
    breakdownFields.some((field) => {
      const a = left.observation.metadata[field],
        b = right.observation.metadata[field];
      return a && b && a !== b;
    })
  )
    return false;
  const a = scopedHours(left);
  const b = scopedHours(right);
  return !a.length || !b.length || a.some((hour) => b.includes(hour));
}

function covers(outer: Witness, inner: Witness) {
  const allCategories = breakdownFields.every((field) => {
    const category = outer.observation.metadata[field];
    return !category || category === inner.observation.metadata[field];
  });
  const outerHours = scopedHours(outer);
  const innerHours = scopedHours(inner);
  return (
    allCategories &&
    (!outerHours.length ||
      (innerHours.length > 0 && innerHours.every((hour) => outerHours.includes(hour))))
  );
}

function scopeKey(row: Witness) {
  return JSON.stringify([
    scopedHours(row),
    ...breakdownFields.map((field) => row.observation.metadata[field]),
  ]);
}

type Metric = 'play_count' | 'skip_count' | 'total_play_duration_ms';
interface MeasuredReport {
  readonly row: Witness;
  readonly value: number;
}

// A broad report can overlap two narrower, mutually disjoint reports. Compare the
// total with and without that report instead of discarding both narrower counts.
function strongestDisjoint(reports: readonly MeasuredReport[]): readonly MeasuredReport[] {
  const pivot = reports.find((report, i) =>
    reports.slice(i + 1).some((other) => overlaps(report.row, other.row))
  );
  if (!pivot) return reports;
  const rest = reports.filter((report) => report !== pivot);
  const withPivot = [
    pivot,
    ...strongestDisjoint(rest.filter((other) => !overlaps(other.row, pivot.row))),
  ];
  const total = (items: readonly MeasuredReport[]) =>
    items.reduce((sum, item) => sum + item.value, 0);
  if (total(withPivot) >= total(rest)) return withPivot;
  const withoutPivot = strongestDisjoint(rest);
  return total(withPivot) >= total(withoutPivot) ? withPivot : withoutPivot;
}

function dailyMetric(group: readonly Witness[], field: Metric) {
  // Collapsing identical scopes bounds the search by distinct breakdowns for one track on one day.
  const mutatingScopes = new Map<string, MeasuredReport>();
  group.forEach((row) => {
    const value = row.observation.metadata[field];
    if (typeof value !== 'number') return;
    const scope = scopeKey(row);
    if (value >= (mutatingScopes.get(scope)?.value ?? -1))
      mutatingScopes.set(scope, { row, value });
  });
  const reports = [...mutatingScopes.values()].sort((a, b) => b.value - a.value);
  if (!reports.length) return { value: null, basis: null };
  // Different hours and reporting categories often form independent groups. Solve
  // each group separately so a choice in one doesn't multiply the work in another.
  const components = reports.reduce<readonly (readonly MeasuredReport[])[]>((groups, report) => {
    const connected = groups.filter((items) =>
      items.some((item) => overlaps(item.row, report.row))
    );
    return [...groups.filter((items) => !connected.includes(items)), [report, ...connected.flat()]];
  }, []);
  const selected = components.flatMap(strongestDisjoint);
  const partial = group.some((row) => !selected.some((item) => covers(item.row, row)));
  return {
    value: selected.reduce((sum, item) => sum + item.value, 0),
    basis: partial ? 'partial_overlap' : selected.length > 1 ? 'disjoint_reports' : 'reported',
  };
}

export function reconcileDaily(group: readonly Witness[]): Witness {
  const playCount = dailyMetric(group, 'play_count');
  const skipCount = dailyMetric(group, 'skip_count');
  const duration = dailyMetric(group, 'total_play_duration_ms');
  const reportedHours = [...new Set(group.flatMap((row) => hours(row)))].sort((a, b) => a - b);
  const primary = group[group.length - 1].observation;
  return {
    observation: {
      ...primary,
      metadata: {
        ...Object.fromEntries(
          Object.entries(primary.metadata).filter(
            ([field]) => !breakdownFields.some((name) => name === field)
          )
        ),
        hours: reportedHours,
        hours_complete: group.every((row) => scopedHours(row).length > 0),
        play_count: playCount.value,
        count_basis: playCount.basis,
        skip_count: skipCount.value,
        skip_count_basis: skipCount.basis,
        total_play_duration_ms: duration.value,
        duration_basis: duration.basis,
      },
    },
    paths: [...new Set(group.flatMap((row) => row.paths))],
  };
}
