import { strict as assert } from 'node:assert';
import test from 'node:test';

import { readGoogleMapsJson } from '../ingestion/google-maps/history';

const read = (data: unknown) => readGoogleMapsJson(JSON.stringify(data), 'example.json');
const timestamp = '2025-01-01T10:00:00Z';
const capturedAt = new Date(timestamp);

void test('on-device Timeline reads both point streams and preserves coincident coordinates', () => {
  const points = read({
    rawSignals: [
      { wifiScan: { timestamp } },
      { activityRecord: { timestamp } },
      { position: { LatLng: '0°, -0°', timestamp, altitudeMeters: 20 } },
    ],
    semanticSegments: [
      { visit: { topCandidate: { placeLocation: { latLng: '3°, 4°' } } } },
      { activity: { start: { latLng: '3°, 4°' }, end: { latLng: '4°, 5°' } } },
      {
        timelinePath: [
          { point: '12.3456789123456°, -24.5°', time: '2025-01-01T12:00:00.123456789+02:00' },
        ],
      },
    ],
    userLocationProfile: { frequentPlaces: [{ placeLocation: '3°, 4°' }] },
  });
  assert.deepEqual(points, [
    {
      latitude: 12.3456789123456,
      longitude: -24.5,
      capturedAt: new Date('2025-01-01T10:00:00.123Z'),
    },
    { latitude: 0, longitude: 0, capturedAt },
  ]);
});

void test('iPhone path offsets cross midnight and use the offset at the segment start', () => {
  const rows = read([
    {
      startTime: '2025-01-02T01:55:00+0200',
      endTime: '2025-01-02T02:15:00+0200',
      timelinePath: [
        { point: 'geo:0,-180', durationMinutesOffsetFromStartTime: '0' },
        { point: 'geo:0.25,-179.5,20', durationMinutesOffsetFromStartTime: '10' },
        { point: 'geo:0.5,-179', durationMinutesOffsetFromStartTime: 10 },
      ],
    },
  ]);
  assert.deepEqual(
    rows.map((point) => point.capturedAt.toISOString()),
    ['2025-01-01T23:55:00.000Z', '2025-01-02T00:05:00.000Z', '2025-01-02T00:05:00.000Z']
  );
  assert.deepEqual(
    rows.map((point) => [point.latitude, point.longitude]),
    [
      [0, -180],
      [0.25, -179.5],
      [0.5, -179],
    ]
  );
});

void test('Takeout record, edit, activity and child-visit raw paths use their own point time', () => {
  const expected = [{ latitude: -12.3456789, longitude: 24.5, capturedAt }];
  const point = { latE7: -123456789, lngE7: 245000000 };
  const record = { latitudeE7: point.latE7, longitudeE7: point.lngE7 };
  const rawPath = { points: [point, { ...point, timestamp }] };
  assert.deepEqual(
    read({
      locations: [
        { ...record, timestampMs: '1735725600000' },
        { ...record, timestamp },
      ],
    }),
    [...expected, ...expected]
  );
  assert.deepEqual(
    read({
      timelineObjects: [
        {
          activitySegment: {
            simplifiedRawPath: rawPath,
            waypointPath: { waypoints: [point] },
            parkingEvent: { location: record, locationSource: 'FROM_RAW_LOCATION', timestamp },
          },
        },
        { placeVisit: { location: record, childVisits: [{ simplifiedRawPath: rawPath }] } },
      ],
    }),
    [...expected, ...expected, ...expected]
  );
  assert.deepEqual(
    read({
      timelineEdits: [
        { placeAggregates: {} },
        { rawSignal: { signal: { wifiScan: {} } } },
        {
          rawSignal: {
            additionalTimestamp: '2025-01-02T10:00:00Z',
            signal: { position: { point, timestamp } },
          },
        },
      ],
    }),
    expected
  );
});

void test('unsupported exports and malformed timed points identify the input that needs correction', () => {
  assert.throws(() => read({ other: [] }), /example.json: expected a Google Maps/u);
  assert.throws(
    () => read([{ latitude: 0, longitude: 0, dateAndTimeUTC: timestamp }]),
    /example.json\[0\]/u
  );
  assert.throws(() => read({ locations: null }), /locations: expected an array/u);
  assert.throws(
    () => read({ rawSignals: [{ position: { LatLng: '12°, ', timestamp } }] }),
    /rawSignals\[0\].position: expected latitude/u
  );
  assert.throws(
    () => read({ rawSignals: [{ position: { LatLng: '91°, 0°', timestamp } }] }),
    /latitude must be/u
  );
  assert.throws(
    () => read({ locations: [{ latitudeE7: 0, longitudeE7: 0, timestampMs: '' }] }),
    /locations\[0\].timestampMs/u
  );
  assert.throws(
    () => read([{ startTime: timestamp, timelinePath: [{ point: 'geo:1,2' }] }]),
    /durationMinutesOffsetFromStartTime/u
  );
  assert.throws(
    () =>
      read({
        semanticSegments: [{ timelinePath: [{ point: '1,2', time: '2025-02-30T10:00:00Z' }] }],
      }),
    /timelinePath\[0\]: invalid timestamp/u
  );
  assert.deepEqual(
    read([{ startTime: timestamp, visit: { topCandidate: { placeLocation: 'geo:1,2' } } }]),
    []
  );
});
