import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { appleMusicIngestor } from '../ingestion/apple-music/ingester';
import { lastfmIngestor } from '../ingestion/lastfm/ingester';
import { runIngestion } from '../ingestion/core/run-ingestion';
import {
  createVectorizationFromConfig,
  DEFAULT_EMBEDDING_POLICY,
} from '../ingestion/vectorization';
import { createSearchService } from '../query/search-service';
import { createScratchDatabaseContext } from './support/scratch-database';

const { service } = createVectorizationFromConfig({
  backendType: 'deterministic',
  modelKey: 'deterministic_hash_v1',
  dimensions: 384,
  batchSize: 4,
  concurrency: 1,
  ...DEFAULT_EMBEDDING_POLICY,
});
const trackId = '10000000000101';
const date = '2020-01-01T12:00:00Z';
const activityName = 'Apple Music - Play Activity.csv';
const dailyName = 'Apple Music - Play History Daily Tracks.csv';
const dailyHeader =
  'Date Played,Hours,Track Identifier,Track Description,Play Count,Skip Count,Play Duration Milliseconds';
const daily = (day: string, hours: string, count: number, skips: number | null = 0) =>
  [day, '"' + hours + '"', trackId, 'Robin Halden - Paper Moons', count, skips, count * 30000].join(
    ','
  );

void test('Apple inner ZIP and later companion drops reconcile exact segments and daily totals', async () => {
  const db = createScratchDatabaseContext('exomem_test_apple_companions_' + String(process.pid));
  await db.provisionOrThrow();
  const prisma = db.createClient();
  const root = await mkdtemp(join(tmpdir(), 'music-account-'));
  const inputs = join(root, 'inputs');
  const run = () =>
    runIngestion(
      prisma,
      appleMusicIngestor(service, db.createClient),
      { sourceDirectoryPath: inputs, modelKey: service.provider.modelKey },
      { inputPath: inputs, dryRun: false }
    );
  try {
    await mkdir(inputs);
    await writeFile(
      join(root, activityName),
      [
        'Event ID,Event Type,Song Name,Event Start Timestamp,Play Duration Milliseconds',
        '10000000000102,PLAY_END,Paper Moons,' + date + ',30000',
      ].join('\n')
    );
    execFileSync('zip', ['-q', 'Apple_Media_Services.zip', activityName], { cwd: root });
    execFileSync('zip', ['-q', join(inputs, 'account.zip'), 'Apple_Media_Services.zip'], {
      cwd: root,
    });
    await run();
    const prior = await prisma.record.findFirstOrThrow();
    await rm(join(inputs, 'account.zip'));
    await writeFile(
      join(inputs, dailyName),
      [dailyHeader, daily('20200101', '12,18', 3), daily('20200102', '10', 2)].join('\n')
    );
    await writeFile(
      join(inputs, 'Apple Music Library Tracks.json'),
      JSON.stringify([
        {
          Title: 'Paper Moons',
          Artist: 'Robin Halden',
          Album: 'Winter Garden',
          'Apple Music Track Identifier': Number(trackId),
          'Track Play Count': 8,
          'Last Played Date': date,
        },
        {
          Title: 'Paper Moons',
          Artist: 'Jonas Berg',
          Album: 'Summer Garden',
          'Apple Music Track Identifier': 10000000000109,
        },
      ])
    );
    await writeFile(
      join(inputs, 'Apple Music - Track Play History.csv'),
      'Track Reference,Track Description,Total plays,Last Event End Timestamp\n' +
        trackId +
        ',Robin Halden - Paper Moons,8,' +
        date
    );
    await writeFile(
      join(inputs, 'Apple Music - Recently Played Tracks.csv'),
      'Track Reference,Track Description,Total plays,Container Description,Last Event End Timestamp\n' +
        trackId +
        ',Robin Halden - Paper Moons,4,Garden Radio,' +
        date
    );
    await writeFile(
      join(inputs, 'Apple Music - Recently Played Containers.csv'),
      'Container Description,Total plays,Last Played Date,Device Identifier\nGarden Radio,7,20200101,10000000000103'
    );
    await writeFile(
      join(inputs, 'Apple Music - Play Statistics.csv'),
      'Genre,Play Count\nInstrumental,5'
    );
    await writeFile(
      join(inputs, 'Apple Music - Top Content.csv'),
      'Content Name,Rank\nWinter Garden,1'
    );
    const result = await run();
    assert.equal(result.metrics.plays, 1);
    assert.equal(result.metrics.dailySummaries, 2);
    assert.equal(result.metrics.accountSummaries, 3);
    assert.equal(result.metrics.reportSummaries, 3);
    const report = await prisma.record.findFirstOrThrow({
      where: {
        recordTypeKey: 'apple_music_report_summary',
        currentVersion: { title: { contains: 'Garden Radio' } },
      },
      include: { currentVersion: true },
    });
    assert.equal(report.occurredAt?.toISOString(), '2020-01-01T00:00:00.000Z');
    assert.match(report.currentVersion?.bodyText ?? '', /Total plays: 7/u);
    assert.doesNotMatch(report.currentVersion?.bodyText ?? '', /Device Identifier/u);
    const version = await prisma.record.findUniqueOrThrow({
      where: { id: prior.id },
      include: { currentVersion: { include: { recordVersionRawItems: true } } },
    });
    assert.ok(version.currentVersion);
    assert.match(version.currentVersion.bodyText ?? '', /Robin Halden — Winter Garden/u);
    assert.equal(version.currentVersion.recordVersionRawItems.length, 5);
    const readSummary = () =>
      prisma.record.findFirstOrThrow({
        where: {
          recordTypeKey: 'apple_music_daily_track_summary',
          occurredAt: new Date('2020-01-01'),
        },
        include: { currentVersion: true },
      });
    const summary = await readSummary();
    assert.ok(summary.currentVersion);
    assert.equal(summary.currentVersion.startAt, null);
    assert.deepEqual(
      Object.entries(summary.currentVersion.metadata as Record<string, unknown>)
        .filter(([key]) => key === 'hours' || key === 'play_count' || key === 'detailed_segments')
        .sort(),
      [
        ['detailed_segments', 1],
        ['hours', [12, 18]],
        ['play_count', 3],
      ]
    );
    await writeFile(join(inputs, dailyName), [dailyHeader, daily('20200101', '18', 1)].join('\n'));
    await run();
    assert.equal(
      ((await readSummary()).currentVersion?.metadata as Record<string, unknown>).play_count,
      3
    );
    await writeFile(join(inputs, dailyName), [dailyHeader, daily('20200101', '20', 1)].join('\n'));
    await run();
    assert.equal(
      ((await readSummary()).currentVersion?.metadata as Record<string, unknown>).play_count,
      4
    );
    await writeFile(join(inputs, dailyName), [dailyHeader, daily('20200101', '12', 2)].join('\n'));
    await run();
    await writeFile(
      join(inputs, dailyName),
      [dailyHeader, daily('20200101', '18', 3, 2)].join('\n')
    );
    await run();
    assert.equal(
      ((await readSummary()).currentVersion?.metadata as Record<string, unknown>).play_count,
      6
    );
    await writeFile(
      join(inputs, dailyName),
      [dailyHeader, daily('20200101', '', 6, null), daily('20200101', '12', 1, null)].join('\n')
    );
    await writeFile(
      join(inputs, activityName),
      'Event ID,Song Name,Track Identifier,Event Start Timestamp,Play Duration Milliseconds\n' +
        '10000000000108,Paper Moons,' +
        trackId +
        ',2020-01-01T04:00:00Z,30000'
    );
    await run();
    const fullDay = (await readSummary()).currentVersion?.metadata as Record<string, unknown>;
    assert.equal(fullDay.play_count, 7);
    assert.equal(fullDay.skip_count, 2);
    assert.equal(fullDay.skip_count_basis, 'partial_overlap');
    assert.equal(fullDay.hours_complete, false);
    assert.equal(fullDay.detailed_segments, 2);
    const byReason = dailyHeader + ',End Reason Type';
    await writeFile(
      join(inputs, dailyName),
      [byReason, daily('20200103', '12', 2) + ',NATURAL_END_OF_TRACK'].join('\n')
    );
    await run();
    await writeFile(
      join(inputs, dailyName),
      [byReason, daily('20200103', '12', 1) + ',PLAYBACK_MANUALLY_PAUSED'].join('\n')
    );
    await run();
    const categories = await prisma.record.findFirstOrThrow({
      where: {
        recordTypeKey: 'apple_music_daily_track_summary',
        occurredAt: new Date('2020-01-03'),
      },
      include: { currentVersion: true },
    });
    assert.equal((categories.currentVersion?.metadata as Record<string, unknown>).play_count, 3);
    await writeFile(
      join(inputs, 'Apple Music - Track Play History.csv'),
      'Track Name,Last Played Date,Is User Initiated\nGlass Rivers,2019-01-01,true\nGlass Rivers,2020-01-01 18:00:00 UTC,true'
    );
    await run();
    const datedSummaries = await prisma.record.findMany({
      where: {
        recordTypeKey: 'apple_music_account_track_summary',
        currentVersion: { title: 'Glass Rivers' },
      },
      orderBy: { occurredAt: 'asc' },
    });
    assert.deepEqual(
      datedSummaries.map((row) => row.occurredAt?.toISOString()),
      ['2019-01-01T00:00:00.000Z', '2020-01-01T18:00:00.000Z']
    );
    const dayFour = daily('20200104', '12', 1);
    const dayFive = daily('20200105', '12', 1)
      .replace(trackId, '')
      .replace('Robin Halden', 'Jonas Berg');
    const creditsHeader =
      'Event ID,Song Name,Artist Name,Album Name,Track Identifier,Event Start Timestamp,Play Duration Milliseconds';
    const complementary = '10000000000112,Glass Harbor,Robin Halden,,,2020-01-06T12:00:00Z,30000';
    await writeFile(
      join(inputs, dailyName),
      [dailyHeader, dayFour.replace(trackId, ''), dayFive].join('\n')
    );
    await writeFile(join(inputs, activityName), [creditsHeader, complementary].join('\n'));
    await run();
    const readDayFour = () =>
      prisma.record.findMany({
        where: {
          recordTypeKey: 'apple_music_daily_track_summary',
          occurredAt: new Date('2020-01-04'),
          deletedAt: null,
        },
        include: { currentVersion: true },
      });
    const originalDay = await readDayFour();
    assert.equal(originalDay.length, 1);
    await writeFile(join(inputs, dailyName), [dailyHeader, dayFour].join('\n'));
    await writeFile(
      join(inputs, activityName),
      [
        creditsHeader,
        '10000000000110,Paper Moons,Robin Halden,Summer Garden,,2020-01-04T12:00:00Z,30000',
        '10000000000111,Paper Moons,,,' + trackId + ',2020-01-05T12:00:00Z,30000',
        complementary.replace('Robin Halden,,', ',Winter Garden,'),
      ].join('\n')
    );
    await run();
    const identifiedDay = await readDayFour();
    assert.deepEqual(
      identifiedDay.map((row) => row.id),
      [originalDay[0].id]
    );
    const dailyMeta = identifiedDay[0].currentVersion?.metadata as Record<string, unknown>;
    assert.equal(dailyMeta.item_id, trackId);
    assert.equal(dailyMeta.play_count, 1);
    assert.equal(dailyMeta.detailed_segments, 0);
    const readCredits = async (day: string) =>
      (
        await prisma.record.findFirstOrThrow({
          where: { recordTypeKey: 'music_track_play', occurredAt: new Date(day + 'T12:00:00Z') },
          include: { currentVersion: true },
        })
      ).currentVersion?.bodyText;
    assert.equal(await readCredits('2020-01-05'), 'Paper Moons — Robin Halden — Winter Garden');
    assert.equal(await readCredits('2020-01-06'), 'Glass Harbor — Robin Halden — Winter Garden');
    await writeFile(
      join(inputs, dailyName),
      [dailyHeader, daily('20200104', '18', 2).replace(trackId, '10000000000114')].join('\n')
    );
    await run();
    const distinctEditions = await readDayFour();
    assert.equal(distinctEditions.length, 2);
    assert.ok(distinctEditions.some((row) => row.id === originalDay[0].id));
    assert.equal(
      distinctEditions.reduce(
        (sum, row) =>
          sum + Number((row.currentVersion?.metadata as Record<string, unknown>).play_count),
        0
      ),
      3
    );
    const versions = await prisma.recordVersion.count();
    assert.equal((await run()).metrics.embeddings, 0);
    assert.equal(await prisma.recordVersion.count(), versions);
    await writeFile(join(inputs, 'Apple Music - Top Content.csv'), 'Unknown,Other\nA,B');
    await assert.rejects(
      run(),
      /Missing listening report columns in Apple Music - Top Content.csv/u
    );
  } finally {
    await prisma.$disconnect();
    await db.drop();
    await rm(root, { recursive: true, force: true });
  }
});

void test('Last.fm preserves simultaneous scrobbles and account identity through overlapping JSON and CSV', async () => {
  const db = createScratchDatabaseContext('exomem_test_lastfm_' + String(process.pid));
  await db.provisionOrThrow();
  const prisma = db.createClient();
  const root = await mkdtemp(join(tmpdir(), 'scrobble-export-'));
  const run = (dryRun = false) =>
    runIngestion(
      prisma,
      lastfmIngestor(service, db.createClient),
      { sourceDirectoryPath: root, modelKey: service.provider.modelKey },
      { inputPath: root, dryRun }
    );
  const path = join(root, 'lastfmstats-demo.json');
  const first = {
    artist: 'Robin Halden',
    track: 'Paper Moons',
    album: 'Winter Garden',
    albumId: '10000000000101',
    date: 1577880000000,
  };
  const second = { ...first, track: 'Glass Rivers' };
  try {
    await writeFile(path, JSON.stringify({ username: 'demo', scrobbles: [first, first, second] }));
    await run(true);
    assert.equal(await prisma.record.count(), 0);
    await run();
    await rm(path);
    await writeFile(
      join(root, 'lastfmstats-demo.csv'),
      '\uFEFFArtist;Album;AlbumId;Track;Date#demo\r\nRobin Halden;;;Glass Rivers;1577880000000'
    );
    await run();
    assert.equal(await prisma.record.count(), 3);
    assert.equal(await prisma.recordVersion.count(), 3);
    const versions = await prisma.recordVersion.findMany({
      where: { title: 'Glass Rivers' },
      include: { recordVersionRawItems: true },
    });
    assert.equal(versions[0].recordVersionRawItems.length, 2);
    assert.match(versions[0].bodyText ?? '', /Winter Garden/u);
    await writeFile(path, JSON.stringify({ username: 'second', scrobbles: [first] }));
    await run();
    assert.equal(await prisma.record.count(), 4);
    const result = await createSearchService({ prisma, vectorizationService: service })({
      query: 'Glass Rivers',
      mode: 'hybrid',
      filter: { sourceKeys: ['lastfm'] },
    });
    assert.ok(result.hits[0]?.passages.length);
    assert.equal((await run()).metrics.embeddings, 0);
    assert.equal(await prisma.recordVersion.count(), 4);
    await writeFile(
      path,
      JSON.stringify({
        username: 'second',
        scrobbles: [{ ...first, track: 'Glass Rivers' }],
      })
    );
    await run();
    assert.equal(await prisma.record.count(), 5);
    const editions = async (albums: readonly string[]) => {
      await writeFile(
        path,
        JSON.stringify({
          username: 'demo',
          scrobbles: albums.map((album) => ({ ...first, album, date: 1577880600000 })),
        })
      );
      await run();
      return prisma.record.findFirstOrThrow({
        where: {
          occurredAt: new Date(1577880600000),
          currentVersion: { bodyText: { endsWith: 'Edition B' } },
        },
        select: { id: true, currentVersionId: true },
      });
    };
    const editionB = await editions(['Edition A', 'Edition B']);
    assert.deepEqual(await editions(['Edition B', 'Edition C']), editionB);
  } finally {
    await prisma.$disconnect();
    await db.drop();
    await rm(root, { recursive: true, force: true });
  }
});
