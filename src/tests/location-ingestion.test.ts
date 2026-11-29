import { strict as assert } from 'node:assert';
import test from 'node:test';

import { readLocationGpx } from '../ingestion/location/gpx';
import { readLocationJson } from '../ingestion/location/observation';

const gpx = (contents: string) =>
  `<g:gpx xmlns:g="http://www.topografix.com/GPX/1/1" version="1.1">${contents}</g:gpx>`;
const segment = (point: string) => `<g:trkseg>${point}</g:trkseg>`;
const point = (time: string) => `<g:trkpt lat="12.25" lon="-24.5">${time}</g:trkpt>`;

void test('JSON and namespaced GPX use the timestamp offset across day boundaries', () => {
  const expected = readLocationJson(
    JSON.stringify([
      {
        latitude: 12.25,
        longitude: -24.5,
        dateAndTimeUTC: '2025-01-02T01:00:00+0200',
        day: 17,
        timeZone: '-0300',
      },
    ]),
    'example.json'
  );
  const first = segment(point('<g:time>2025-01-01T23:00:00Z</g:time>'));
  const second = segment(point('<g:time><![CDATA[2025-01-02T01:00:00+02:00]]></g:time>'));
  assert.deepEqual(readLocationGpx(gpx(`<g:trk>${first}${second}</g:trk>`), 'example.gpx'), [
    ...expected,
    ...expected,
  ]);
  assert.equal(expected[0].capturedAt.toISOString(), '2025-01-01T23:00:00.000Z');
});

void test('invalid data fails with a file and observation locator', () => {
  const json = (dateAndTimeUTC: string, latitude: unknown, longitude: unknown) =>
    readLocationJson(JSON.stringify([{ dateAndTimeUTC, latitude, longitude }]), 'example.json');
  const goodTime = '2025-01-01T23:00:00Z';
  assert.throws(() => json(goodTime, 91, 0), /example.json, row 1: latitude/u);
  assert.throws(() => json(goodTime, 0, ''), /longitude/u);
  assert.throws(() => json('2025-02-30T23:00:00Z', 0, 0), /invalid timestamp/u);
  assert.throws(() => json('2025-01-01T23:00:00', 0, 0), /explicit UTC offset/u);
  assert.throws(() => readLocationJson('{}', 'example.json'), /array/u);
  const read = (contents: string) => readLocationGpx(gpx(contents), 'example.gpx');
  assert.throws(() => read(`<g:trk>${segment(point(''))}</g:trk>`), /track 1, segment 1, point 1/u);
  assert.throws(() => read('<g:rte/>'), /timestamped GPX tracks/u);
  assert.throws(() => readLocationGpx('<gpx version="1.1"/>', 'example.gpx'), /GPX 1.1/u);
});
