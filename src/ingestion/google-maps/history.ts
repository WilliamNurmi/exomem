import { LocationObservation, readInstant, readObservation } from '../location/observation';

type JsonObject = Readonly<Record<string, unknown>>;
type ReadRows = (row: JsonObject, path: string) => readonly LocationObservation[];

function object(value: unknown, path: string): JsonObject {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error(`${path}: expected a JSON object.`);
  return value as JsonObject;
}

function rows(value: unknown, path: string, read: ReadRows): readonly LocationObservation[] {
  if (!Array.isArray(value)) throw new Error(`${path}: expected an array.`);
  return value.flatMap((entry: unknown, index) => {
    const locator = `${path}[${index}]`;
    return read(object(entry, locator), locator);
  });
}

function integer(value: unknown, path: string): number {
  const parsed = typeof value === 'string' && /^-?\d+$/u.test(value) ? Number(value) : value;
  if (typeof parsed !== 'number' || !Number.isSafeInteger(parsed))
    throw new Error(`${path}: expected an integer.`);
  return parsed;
}

function isoFromMillis(value: number, path: string): string {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) throw new Error(`${path}: timestamp is out of range.`);
  return date.toISOString();
}

// PostgreSQL stores capture instants at millisecond precision. The raw JSON retains every digit.
function millisecondTime(value: unknown): unknown {
  return typeof value === 'string'
    ? value.replace(/(\.\d{3})\d{1,6}(?=Z$|[+-]\d{2}:?\d{2}$)/u, '$1')
    : value;
}

function captureTime(row: JsonObject, path: string): unknown {
  return row.timestamp !== undefined
    ? millisecondTime(row.timestamp)
    : isoFromMillis(integer(row.timestampMs, path + '.timestampMs'), path);
}

function e7Point(latitude: unknown, longitude: unknown, time: unknown, path: string) {
  return readObservation(
    integer(latitude, path + ' latitudeE7') / 10_000_000,
    integer(longitude, path + ' longitudeE7') / 10_000_000,
    time,
    path
  );
}

function phonePoint(value: unknown, time: unknown, path: string) {
  const parts =
    typeof value === 'string'
      ? value
          .trim()
          .replace(/^geo:/u, '')
          .split(',')
          .map((part) => part.trim().replace(/°$/u, ''))
      : [];
  const decimal = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/iu;
  if ((parts.length !== 2 && parts.length !== 3) || !parts.every((part) => decimal.test(part))) {
    throw new Error(`${path}: expected latitude,longitude with optional altitude.`);
  }
  return readObservation(Number(parts[0]), Number(parts[1]), time, path);
}

function pathPointTime(point: JsonObject, segment: JsonObject, path: string): unknown {
  if (point.time !== undefined) return millisecondTime(point.time);
  const minutes = integer(
    point.durationMinutesOffsetFromStartTime,
    path + '.durationMinutesOffsetFromStartTime'
  );
  const start = readInstant(millisecondTime(segment.startTime), path + ' segment startTime');
  return isoFromMillis(start.getTime() + minutes * 60_000, path);
}

const phoneSegment: ReadRows = (segment, path) => {
  if (segment.timelinePath !== undefined) {
    return rows(segment.timelinePath, path + '.timelinePath', (point, locator) => [
      phonePoint(point.point, pathPointTime(point, segment, locator), locator),
    ]);
  }
  if (
    'visit' in segment ||
    'activity' in segment ||
    'timelineMemory' in segment ||
    ('startTime' in segment && 'endTime' in segment)
  )
    return [];
  throw new Error(`${path}: expected a Google Maps Timeline segment.`);
};

const phoneSignal: ReadRows = (signal, path) => {
  if (signal.position === undefined) return [];
  const position = object(signal.position, path + '.position');
  return [phonePoint(position.LatLng, millisecondTime(position.timestamp), path + '.position')];
};

const takeoutRecord: ReadRows = (row, path) => [
  e7Point(row.latitudeE7, row.longitudeE7, captureTime(row, path), path),
];

function simplifiedPath(segment: JsonObject, path: string): readonly LocationObservation[] {
  if (segment.simplifiedRawPath === undefined) return [];
  const rawPath = object(segment.simplifiedRawPath, path + '.simplifiedRawPath');
  if (rawPath.points === undefined) return [];
  return rows(rawPath.points, path + '.simplifiedRawPath.points', (point, locator) =>
    point.timestamp === undefined && point.timestampMs === undefined
      ? []
      : [e7Point(point.latE7, point.lngE7, captureTime(point, locator), locator)]
  );
}

const visitPaths: ReadRows = (visit, path) => [
  ...simplifiedPath(visit, path),
  ...(visit.childVisits === undefined
    ? []
    : rows(visit.childVisits, path + '.childVisits', visitPaths)),
];

function parkingPosition(activity: JsonObject, path: string): readonly LocationObservation[] {
  if (activity.parkingEvent === undefined) return [];
  const locator = path + '.parkingEvent';
  const event = object(activity.parkingEvent, locator);
  if (event.locationSource !== 'FROM_RAW_LOCATION' || event.timestamp === undefined) return [];
  const position = object(event.location, locator + '.location');
  return [
    e7Point(position.latitudeE7, position.longitudeE7, millisecondTime(event.timestamp), locator),
  ];
}

const takeoutSegment: ReadRows = (segment, path) => {
  if (segment.activitySegment !== undefined) {
    const locator = path + '.activitySegment';
    const activity = object(segment.activitySegment, locator);
    return [...simplifiedPath(activity, locator), ...parkingPosition(activity, locator)];
  }
  if (segment.placeVisit !== undefined) {
    const locator = path + '.placeVisit';
    return visitPaths(object(segment.placeVisit, locator), locator);
  }
  throw new Error(`${path}: expected an activitySegment or placeVisit.`);
};

const takeoutEdit: ReadRows = (edit, path) => {
  if (edit.rawSignal === undefined) return [];
  const raw = object(edit.rawSignal, path + '.rawSignal');
  const signal = object(raw.signal, path + '.rawSignal.signal');
  if (signal.position === undefined) return [];
  const locator = path + '.rawSignal.signal.position';
  const position = object(signal.position, locator);
  const point = object(position.point, locator + '.point');
  return [e7Point(point.latE7, point.lngE7, captureTime(position, locator), locator)];
};

export function readGoogleMapsJson(text: string, filename: string): readonly LocationObservation[] {
  const data: unknown = JSON.parse(text);
  if (Array.isArray(data)) return rows(data, filename, phoneSegment);
  const root = object(data, filename);
  if ('locations' in root) return rows(root.locations, filename + '.locations', takeoutRecord);
  if ('timelineObjects' in root)
    return rows(root.timelineObjects, filename + '.timelineObjects', takeoutSegment);
  if ('timelineEdits' in root)
    return rows(root.timelineEdits, filename + '.timelineEdits', takeoutEdit);
  if ('semanticSegments' in root || 'rawSignals' in root) {
    return [
      ...(root.semanticSegments === undefined
        ? []
        : rows(root.semanticSegments, filename + '.semanticSegments', phoneSegment)),
      ...(root.rawSignals === undefined
        ? []
        : rows(root.rawSignals, filename + '.rawSignals', phoneSignal)),
    ];
  }
  throw new Error(
    `${filename}: expected a Google Maps Timeline or Takeout location history export.`
  );
}
