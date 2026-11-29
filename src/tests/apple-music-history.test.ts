import { strict as assert } from 'node:assert';
import test from 'node:test';
import { readActivity, readLibrary } from '../ingestion/apple-music/history';
import { activitySlots } from '../ingestion/apple-music/activity-slots';

const header =
  'Event ID,Event Type,Event Start Timestamp,Event End Timestamp,Play Duration Milliseconds,Song Name,Album Name,End Reason Type';
const first =
  ',PLAY_END,2020-01-01T12:00:00+02:00,2020-01-01T12:00:30+02:00,30000,"Paper, ""Moons""",Winter Garden,TRACK_SKIPPED_FORWARDS';
const second = ',PLAY_END,1577872800,1577872830000,0,Second Song,,PLAYBACK_MANUALLY_PAUSED';

void test('partial track credits preserve all compatible same-instant slots across Apple drops', () => {
  const drop = (path: string, credits: readonly string[]) =>
    readActivity(
      [
        'Song Name,Artist Name,Album Name,Event Start Timestamp,Play Duration Milliseconds',
        ...credits.map((credit) => 'Paper Moons,' + credit + ',2020-01-01T12:00:00Z,30000'),
      ].join('\n')
    ).observations.map((observation) => ({ observation, paths: [path] }));
  const groups = activitySlots([
    ...drop('first', ['Robin Halden,', ',Edition A']),
    ...drop('second', ['Robin Halden,Edition A', 'Robin Halden,Edition B']),
  ]);
  assert.equal(groups.length, 2);
  assert.ok(groups.every((slot) => slot.length === 2));
});

void test('Apple playback keeps reported segments and preserves multiplicity through row reordering', () => {
  const rows = [
    first,
    first,
    second,
    ',PLAY_START,,,,,,',
    ',LYRIC_DISPLAY,,,,,,',
    ',PLAY_END,,,,,,SCRUB_END',
    ',PLAY_END,,,,,,FAILED_TO_LOAD',
  ];
  const read = (lines: string[]) => readActivity('\uFEFF' + [header, ...lines].join('\r\n'));
  const batch = read(rows);
  assert.equal(batch.ignoredActivityRows, 4);
  assert.equal(batch.observations.length, 3);
  const keys = batch.observations.map((play) => play.externalId).sort();
  assert.equal(new Set(keys).size, 3);
  assert.deepEqual(
    keys,
    read([...rows].reverse())
      .observations.map((play) => play.externalId)
      .sort()
  );
  const play = batch.observations.find((play) => play.durationMs === 30000);
  assert.ok(play);
  assert.equal(play.title, 'Paper, "Moons"');
  assert.equal(play.startAt, '2020-01-01T10:00:00.000Z');
  assert.equal(play.endAt, '2020-01-01T10:00:30.000Z');
  assert.equal(play.artist, null);
  assert.ok(batch.observations.some((play) => play.durationMs === 0));
});

void test('Apple CSV validates headers, times, durations and quoted fields even when exports are empty', () => {
  assert.equal(readActivity(header).observations.length, 0);
  assert.throws(() => readActivity(''), /Empty Apple Music/u);
  assert.throws(() => readActivity('Track Description,Date Played'), /Missing playback columns/u);
  assert.throws(
    () => readActivity(header + '\n' + first.replace('30000', '-1')),
    /duration at CSV row 2/u
  );
  assert.throws(
    () => readActivity(header + '\n' + first.replace('+02:00', '')),
    /timestamp at CSV row 2/u
  );
  assert.throws(() => readActivity(header + '\n' + first + ',"'), /Quote/u);
});

void test('library counters keep unknown dates and never create a timeline from a count', () => {
  const track = {
    trackId: '1000000000000002',
    title: 'Paper Moons',
    artist: null,
    album: null,
    playCount: 3,
    lastPlayedAt: null,
  };
  const snapshot = {
    format: 'apple_music_library_v1',
    libraryId: '1000000000000001',
    libraryTrackCount: 2,
    tracks: [track, { ...track, trackId: '1000000000000003', playCount: 0 }],
  };
  const observations = readLibrary(JSON.stringify(snapshot)).observations;
  assert.equal(observations.length, 1);
  assert.equal(observations[0].recordTypeKey, 'apple_music_library_play_summary');
  assert.equal(observations[0].occurredAt, null);
  assert.equal(observations[0].metadata.play_count, 3);
  assert.throws(
    () => readLibrary(JSON.stringify({ ...snapshot, tracks: [track, track] })),
    /track list/u
  );
});
