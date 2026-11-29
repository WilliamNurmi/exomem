import { groupByToMap } from '../engine/grouping';
import { keyText, Witness } from './companions';
import { Observation } from './history';

function credits(play: Observation): readonly (string | null)[] {
  return [
    play.title === 'Unidentified Apple Music play' ? null : play.title,
    play.artist,
    play.album,
  ].map((value) => (value ? keyText(value) : null));
}

function agreement(left: Observation, right: Observation) {
  const previous = credits(left);
  const current = credits(right);
  if (current.some((value, index) => value && previous[index] && value !== previous[index]))
    return -1;
  return current.filter((value, index) => value && value === previous[index]).length;
}

// Rows without an Apple event ID have only an ordinal within each file. A partial
// export may move the same track from ordinal one to zero. Anchor slots to the
// earliest evidence and match compatible track credits before assigning new slots.
export function activitySlots(group: readonly Witness[]): readonly (readonly Witness[])[] {
  const drops = groupByToMap(group, (row) => row.paths[0]);
  if (drops.size === 1) return group.map((row) => [row]);
  const base = group[0].observation.externalId.split('/')[0];
  // Only one row per input file can contribute to a slot.
  const mutatingSlots: Witness[][] = [];
  drops.forEach((rows) => {
    const edges = rows.map((row) =>
      mutatingSlots
        .flatMap((slot, index) => {
          const scores = slot.map((prior) => agreement(prior.observation, row.observation));
          return scores.includes(-1) ? [] : [{ index, score: Math.max(...scores) }];
        })
        .sort((a, b) => b.score - a.score)
    );
    // An augmenting path reserves one prior slot per row without losing a compatible
    // match when two incomplete credits compete for the same slot.
    const mutatingClaims = new Map<number, number>();
    const assign = (rowIndex: number, visited: Set<number>): boolean => {
      const available = edges[rowIndex].filter(({ index }) => !visited.has(index));
      const free = available.find(({ index }) => !mutatingClaims.has(index));
      if (free) {
        mutatingClaims.set(free.index, rowIndex);
        return true;
      }
      return available.some(({ index }) => {
        if (visited.has(index)) return false;
        visited.add(index);
        const previous = mutatingClaims.get(index);
        if (previous === undefined || !assign(previous, visited)) return false;
        mutatingClaims.set(index, rowIndex);
        return true;
      });
    };
    const ordered = edges
      .map((candidates, i) => ({
        i,
        choices: candidates.length,
        score: candidates.length ? candidates[0].score : 0,
      }))
      .sort((a, b) => a.choices - b.choices || b.score - a.score);
    ordered.forEach(({ i }) => assign(i, new Set()));
    const assigned = new Map([...mutatingClaims].map(([slot, rowIndex]) => [rowIndex, slot]));
    rows.forEach((row, i) => {
      const index = assigned.get(i) ?? mutatingSlots.length;
      const aligned = {
        ...row,
        observation: { ...row.observation, externalId: base + '/' + String(index) },
      };
      if (index === mutatingSlots.length) mutatingSlots.push([aligned]);
      else mutatingSlots[index].push(aligned);
    });
  });
  return mutatingSlots;
}
