const DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/u;
const DEFAULT_HOME_TIMEZONE = 'Europe/Helsinki';

export const isDateOnlyString = (value: string): boolean =>
  DATE_ONLY_PATTERN.test(value);

export const resolveHomeTimezone = (): string => {
  const configured = process.env.EXOMEM_HOME_TIMEZONE?.trim();

  return configured === undefined || configured.length === 0
    ? DEFAULT_HOME_TIMEZONE
    : configured;
};

// UTC instant of local midnight at the start of the given calendar date.
export const localDateStartUtc = (dateOnly: string, timeZone: string): Date => {
  const parts = parseDateOnly(dateOnly);

  return utcInstantOfLocalMidnight(parts, timeZone);
};

// UTC instant of the last representable millisecond of the given local
// calendar date (next local midnight minus 1 ms), so inclusive lte bounds
// cover the whole day.
export const localDateEndUtc = (dateOnly: string, timeZone: string): Date => {
  const parts = parseDateOnly(dateOnly);
  const nextDayUtcNoon = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + 1));
  const nextParts = {
    year: nextDayUtcNoon.getUTCFullYear(),
    month: nextDayUtcNoon.getUTCMonth() + 1,
    day: nextDayUtcNoon.getUTCDate(),
  };

  return new Date(utcInstantOfLocalMidnight(nextParts, timeZone).valueOf() - 1);
};

interface DateOnlyParts {
  readonly year: number;
  readonly month: number;
  readonly day: number;
}

const parseDateOnly = (dateOnly: string): DateOnlyParts => {
  if (!isDateOnlyString(dateOnly)) {
    throw new Error(`Expected date-only string (YYYY-MM-DD), got "${dateOnly}".`);
  }

  const [year, month, day] = dateOnly.split('-').map(Number);
  const roundTrip = new Date(Date.UTC(year, month - 1, day));
  const isRealCalendarDate =
    roundTrip.getUTCFullYear() === year &&
    roundTrip.getUTCMonth() + 1 === month &&
    roundTrip.getUTCDate() === day;

  if (!isRealCalendarDate) {
    throw new Error(`"${dateOnly}" is not a valid calendar date.`);
  }

  return { year, month, day };
};

// DST-safe: guess the instant as if the zone matched UTC, measure the zone's
// wall-clock offset at that guess, correct, and re-measure once in case the
// correction crossed a DST transition. For zones whose transition does not
// touch midnight (e.g. Europe/Helsinki at 03:00/04:00) this is exact.
const utcInstantOfLocalMidnight = (parts: DateOnlyParts, timeZone: string): Date => {
  const guessMs = Date.UTC(parts.year, parts.month - 1, parts.day);
  const firstOffsetMs = timeZoneOffsetMs(new Date(guessMs), timeZone);
  const correctedMs = guessMs - firstOffsetMs;
  const secondOffsetMs = timeZoneOffsetMs(new Date(correctedMs), timeZone);

  return new Date(guessMs - secondOffsetMs);
};

// Offset of the zone's wall clock from UTC at the given instant, in ms
// (positive east of UTC, e.g. Europe/Helsinki summer = +3h).
const timeZoneOffsetMs = (instant: Date, timeZone: string): number => {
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
  const partValues = formatter
    .formatToParts(instant)
    .reduce<Readonly<Record<string, number>>>(
      (accumulator, part) =>
        part.type === 'literal'
          ? accumulator
          : { ...accumulator, [part.type]: Number(part.value) },
      {},
    );
  const wallClockAsUtcMs = Date.UTC(
    partValues.year,
    partValues.month - 1,
    partValues.day,
    partValues.hour,
    partValues.minute,
    partValues.second,
  );

  return wallClockAsUtcMs - Math.floor(instant.valueOf() / 1000) * 1000;
};
