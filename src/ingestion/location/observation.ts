export interface LocationObservation {
  readonly latitude: number;
  readonly longitude: number;
  readonly capturedAt: Date;
}

const timestampPattern =
  /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,3})0*)?(Z|[+-]\d{2}:?\d{2})$/u;

export const readInstant = (value: unknown, locator: string): Date => {
  const match = typeof value === 'string' ? timestampPattern.exec(value) : null;
  if (match === null)
    throw new Error(
      `${locator}: supply an ISO timestamp with an explicit UTC offset and millisecond precision or coarser.`
    );
  const wallTime = `${match[1]}.${(match[2] || '').padEnd(3, '0')}`;
  const calendar = new Date(`${wallTime}Z`);
  const offset = match[3].replace(/^([+-]\d{2})(\d{2})$/u, '$1:$2');
  const instant = new Date(wallTime + offset);
  if (
    !Number.isFinite(instant.getTime()) ||
    !Number.isFinite(calendar.getTime()) ||
    calendar.toISOString() !== `${wallTime}Z`
  ) {
    throw new Error(`${locator}: invalid timestamp or UTC offset.`);
  }
  return instant;
};

const coordinate = (value: unknown, bound: number, name: string, locator: string): number => {
  if (typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) > bound) {
    throw new Error(`${locator}: ${name} must be a finite number between ${-bound} and ${bound}.`);
  }
  return value === 0 ? 0 : value;
};

export const readObservation = (
  latitude: unknown,
  longitude: unknown,
  time: unknown,
  locator: string
): LocationObservation => ({
  latitude: coordinate(latitude, 90, 'latitude', locator),
  longitude: coordinate(longitude, 180, 'longitude', locator),
  capturedAt: readInstant(time, locator),
});

export const readLocationJson = (
  text: string,
  filename: string
): readonly LocationObservation[] => {
  const rows: unknown = JSON.parse(text);
  if (!Array.isArray(rows)) throw new Error(`${filename}: expected a Location Log JSON array.`);
  return rows.map((row: unknown, index) => {
    const locator = `${filename}, row ${index + 1}`;
    if (
      typeof row !== 'object' ||
      row === null ||
      !('dateAndTimeUTC' in row) ||
      !('latitude' in row) ||
      !('longitude' in row)
    ) {
      throw new Error(`${locator}: expected dateAndTimeUTC, latitude and longitude.`);
    }
    return readObservation(row.latitude, row.longitude, row.dateAndTimeUTC, locator);
  });
};
