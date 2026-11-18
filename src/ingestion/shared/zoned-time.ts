export interface NaiveWallTime {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
}

const NAIVE_WALL_TIME_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})$/u;

export const parseNaiveWallTime = (value: string): NaiveWallTime | null => {
  const match = value.match(NAIVE_WALL_TIME_PATTERN);

  if (match === null) {
    return null;
  }

  return {
    year: Number(match[1]),
    month: Number(match[2]),
    day: Number(match[3]),
    hour: Number(match[4]),
    minute: Number(match[5]),
    second: Number(match[6]),
  };
};

// Two-pass conversion of a naive wall-clock time in an IANA timezone to UTC:
// the first pass guesses with the offset at the wall time read as UTC, the
// second corrects for DST transitions near the guess.
export const zonedWallTimeToUtc = (
  wallTime: NaiveWallTime,
  timeZone: string,
): Date => {
  const wallClockUtcMs = Date.UTC(
    wallTime.year,
    wallTime.month - 1,
    wallTime.day,
    wallTime.hour,
    wallTime.minute,
    wallTime.second,
  );
  const firstOffsetMs = getTimeZoneOffsetMs(new Date(wallClockUtcMs), timeZone);
  const firstCandidate = new Date(wallClockUtcMs - firstOffsetMs);
  const correctedOffsetMs = getTimeZoneOffsetMs(firstCandidate, timeZone);

  return new Date(wallClockUtcMs - correctedOffsetMs);
};

export const getTimeZoneOffsetMinutes = (date: Date, timeZone: string): number =>
  Math.round(getTimeZoneOffsetMs(date, timeZone) / 60_000);

export const getTimeZoneOffsetMs = (date: Date, timeZone: string): number => {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  const partByType = formatter
    .formatToParts(date)
    .filter((part) => part.type !== 'literal')
    .reduce<Readonly<Partial<Record<string, string>>>>(
      (accumulator, part) => ({
        ...accumulator,
        [part.type]: part.value,
      }),
      {},
    );
  const zonedUtcMs = Date.UTC(
    readDateTimePart(partByType, 'year'),
    readDateTimePart(partByType, 'month') - 1,
    readDateTimePart(partByType, 'day'),
    readDateTimePart(partByType, 'hour'),
    readDateTimePart(partByType, 'minute'),
    readDateTimePart(partByType, 'second'),
  );

  return zonedUtcMs - date.getTime();
};

const readDateTimePart = (
  partByType: Readonly<Partial<Record<string, string>>>,
  partKey: string,
): number => {
  const rawValue = partByType[partKey];
  const value = rawValue === undefined ? NaN : Number(rawValue);

  if (!Number.isInteger(value)) {
    throw new Error(
      `Unable to resolve date/time part "${partKey}" from Intl formatter.`,
    );
  }

  return value;
};
