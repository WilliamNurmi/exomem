import assert from 'node:assert/strict';
import test from 'node:test';

import { HistoryMember } from '../ingestion/spotify/discovery';
import { Family, readHistory } from '../ingestion/spotify/history';
import { reconcileHistory, witnessKey } from '../ingestion/spotify/reconcile';

const track = {
  ts: '2020-01-01T12:00:30Z',
  ms_played: 30000,
  master_metadata_track_name: 'Paper Moons',
  master_metadata_album_artist_name: 'Robin Halden',
  spotify_track_uri: 'spotify:track:10000000000101',
};
const basic = {
  endTime: '2020-01-01 12:00',
  msPlayed: 30000,
  artistName: 'Robin Halden',
  trackName: 'Paper Moons',
};

function member(
  drop: string,
  rows: readonly unknown[],
  family: Family = 'audio',
  account = 'first',
  shard = '0'
): HistoryMember {
  return {
    account,
    label: account,
    drop,
    family,
    name: 'history.json',
    hash: shard,
    sourcePath: [account, drop, shard].join('/'),
    content: JSON.stringify(rows),
  };
}

void test('merges whole drops, preserving repeated rows across shards, separate accounts and zero-duration plays', () => {
  const inputs = [
    member('one', [track, { ...track, ms_played: 0 }]),
    member('one', [track], 'audio', 'first', '1'),
    member('two', [{ ...track, skipped: false }]),
    member('one', [track], 'audio', 'second'),
  ];
  const first = reconcileHistory(inputs, []);
  assert.equal(first.plays.length, 4);
  assert.equal(first.plays.filter((s) => s.play.duration === 0).length, 1);
  assert.equal(new Set(first.plays.map((p) => p.externalId)).size, 4);
  const stored = first.plays.map((p) => ({
    externalId: p.externalId,
    group: p.group,
    witnesses: p.witnesses.map(witnessKey),
  }));
  const next = reconcileHistory([...inputs].reverse(), stored);
  const ids = (plays: typeof first.plays) =>
    plays.map((p) => [p.externalId, p.play.duration, p.play.attributes.skipped ?? null]).sort();
  assert.deepEqual(ids(first.plays), ids(next.plays));
});

void test('matches basic rows once per drop across a catalog rename and duration correction', () => {
  const renamed = { ...track, master_metadata_track_name: 'Garden Lanterns', ms_played: 40000 };
  const inputs = [
    member('old', [track]),
    member('new', [renamed]),
    member('short-old', [basic], 'music'),
    member('short-new', [{ ...basic, trackName: 'Garden Lanterns', msPlayed: 40000 }], 'music'),
  ];
  const result = reconcileHistory(inputs, []);
  assert.equal(result.plays.length, 1);
  assert.equal(result.metrics.basicMatches, 2);
  assert.equal(result.plays[0].witnesses.length, 4);
  assert.equal(result.plays[0].basicAliases.length, 2);
});

void test('ambiguous basic evidence stays raw and an unrelated item in the same minute remains a play', () => {
  const rows = [
    member('full', [track, { ...track, ts: '2020-01-01T12:00:45Z' }]),
    member('short', [basic, { ...basic, trackName: 'Dawn Chorus' }], 'music'),
  ];
  const result = reconcileHistory(rows, []);
  assert.equal(result.plays.length, 3);
  assert.equal(result.metrics.ambiguousBasic, 1);
  assert.equal(
    result.plays.filter((p) => p.play.precision === 'instant').flatMap((p) => p.witnesses).length,
    2
  );
  assert.ok(result.plays.some((p) => p.play.title === 'Dawn Chorus'));
});

void test('identifies spoken word, video, anonymous plays and nullable flags without indexing technical identifiers', () => {
  const rows = [
    { ts: track.ts, ms_played: 0, offline: null, username: 'example', ip_addr: '192.0.2.1' },
    {
      ts: track.ts,
      ms_played: 20000,
      audiobook_title: 'River Almanac',
      audiobook_chapter_title: 'Spring',
      audiobook_chapter_uri: 'spotify:chapter:10000000000103',
      skipped: false,
    },
    {
      ts: track.ts,
      ms_played: 10000,
      episode_name: 'A Winter Walk',
      episode_show_name: 'Garden Radio',
    },
  ];
  const items = readHistory(JSON.stringify(rows), 'video', 'video.json').map((row) => row.play);
  assert.deepEqual(
    items.map((p) => p.type),
    ['spotify_unidentified_play', 'audiobook_chapter_play', 'podcast_episode_play']
  );
  assert.ok(items.every((p) => p.medium === 'video'));
  assert.deepEqual(items[0].attributes, {});
  assert.equal(items[1].attributes.skipped, false);
  assert.doesNotMatch(JSON.stringify(items), /username|192\.0\.2\.1/u);
  const podcast = readHistory(
    JSON.stringify([
      { endTime: basic.endTime, msPlayed: 0, episodeName: 'Bells', podcastName: 'Garden Radio' },
    ]),
    'podcast',
    'basic.json'
  );
  assert.equal(podcast[0].play.type, 'podcast_episode_play');
  assert.throws(() => readHistory('[', 'video', 'video.json'), /Invalid JSON in video.json/u);
  assert.throws(
    () => readHistory(JSON.stringify([{ ...track, ms_played: -10 }]), 'audio', 'audio.json'),
    /ms_played.*row 1/u
  );
  assert.throws(
    () =>
      reconcileHistory(
        [
          member('one', [
            { ...track, username: 'example-one' },
            { ...track, username: 'example-two' },
          ]),
        ],
        []
      ),
    /Different Spotify usernames/u
  );
});

void test('repartitioning identical extended rows in a later drop preserves their multiset', () => {
  const initial = member('initial', [track, track]);
  const pieces = [
    member('new', [track], 'audio', 'first', '1'),
    member('new', [track], 'audio', 'first', '2'),
  ];
  assert.equal(reconcileHistory([initial, ...pieces], []).plays.length, 2);
});
