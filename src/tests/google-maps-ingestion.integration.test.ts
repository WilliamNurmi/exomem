import { strict as assert } from 'node:assert';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { runIngestion } from '../ingestion/core/run-ingestion';
import { googleMapsIngestor } from '../ingestion/google-maps/ingester';
import { locationIngestor } from '../ingestion/location/ingester';
import { sha256Hex } from '../ingestion/shared/hash';
import { createGetService } from '../query/get-service';
import { createListRecordsService } from '../query/list-records-service';
import { createScratchDatabaseContext } from './support/scratch-database';

void test('Google Maps keeps original files, accumulates evidence across drops and isolates the Location Log source', async () => {
  const scratch = createScratchDatabaseContext('exomem_test_google_maps_' + String(process.pid));
  await scratch.provisionOrThrow();
  const prisma = scratch.createClient();
  const directory = await mkdtemp(join(tmpdir(), 'google-maps-test-'));
  const run = (inputPath: string, dryRun = false) =>
    runIngestion(prisma, googleMapsIngestor, { inputPath }, { inputPath, dryRun });
  const timestamp = '2025-01-01T10:00:00Z';
  const latitude = 12.3456789;
  const longitude = -24.5;
  const point = { point: '12.3456789°, -24.5°', time: timestamp };
  const phone =
    '\uFEFF' +
    JSON.stringify({
      semanticSegments: [{ timelinePath: [point, point, { ...point, point: '0°, 0°' }] }],
    }) +
    '\r\n';
  const phonePath = join(directory, 'renamed-phone.json');
  const monthly = JSON.stringify({
    timelineObjects: [
      {
        activitySegment: {
          simplifiedRawPath: { points: [{ latE7: 123456789, lngE7: -245000000, timestamp }] },
        },
      },
    ],
  });
  const year = join(directory, 'Semantic Location History', '2025');
  try {
    await writeFile(phonePath, phone);
    const dry = await run(phonePath, true);
    assert.equal(dry.metrics.distinctFixCount, 2);
    assert.equal(await prisma.record.count(), 0);
    assert.equal(await prisma.rawItem.count(), 0);
    await run(phonePath);
    const list = createListRecordsService({ prisma });
    const get = createGetService({ prisma });
    const browse = () =>
      list({
        filter: {
          sourceKeys: ['google_maps'],
          location: { capturedAt: { gte: timestamp, lte: timestamp } },
        },
      });
    const original = await browse();
    assert.equal(original.records.length, 2);
    const countVersions = await prisma.recordVersion.count();
    await mkdir(year, { recursive: true });
    await writeFile(join(year, '2025_JANUARY.json'), monthly);
    await writeFile(join(directory, 'Settings.json'), '{}');
    await writeFile(join(directory, 'duplicate.json'), phone);
    const visits = JSON.stringify([{ visit: { topCandidate: { placeLocation: 'geo:0,0' } } }]);
    await writeFile(join(directory, 'visits.json'), visits);
    const overlap = await run(directory);
    assert.equal(overlap.metrics.fileCount, 3);
    assert.equal(overlap.metrics.observationCount, 4);
    await run(directory);
    assert.equal(await prisma.recordVersion.count(), countVersions);
    assert.deepEqual(
      (await browse()).records.map((record) => record.id).sort(),
      original.records.map((record) => record.id).sort()
    );
    const opened = await Promise.all(
      original.records.map((record) =>
        get({
          target: { ref: { id: record.id } },
          include: { locations: true, rawProvenance: true },
        })
      )
    );
    const fix = opened.find((item) => item.related?.locations?.[0]?.latitude === latitude);
    assert.deepEqual(fix?.related?.locations, [
      { latitude, longitude, capturedAt: new Date(timestamp).toISOString() },
    ]);
    assert.deepEqual(
      fix.related.rawProvenance?.rawItems?.map((item) => item.sha256).sort(),
      [sha256Hex(phone), sha256Hex(monthly)].sort()
    );
    const raw = await prisma.rawItem.findMany();
    assert.deepEqual(raw.map((item) => item.textPayload).sort(), [phone, monthly, visits].sort());

    const badPath = join(directory, 'bad.json');
    await writeFile(
      badPath,
      JSON.stringify({ locations: [{ latitudeE7: null, longitudeE7: 0, timestamp }] })
    );
    await assert.rejects(run(directory), /bad.json.locations\[0\]/u);
    assert.equal(await prisma.rawItem.count(), 3);
    assert.equal(await prisma.record.count(), 2);
    await writeFile(badPath, JSON.stringify([{ latitude, longitude, dateAndTimeUTC: timestamp }]));
    await runIngestion(
      prisma,
      locationIngestor,
      { inputPath: badPath },
      { inputPath: badPath, dryRun: false }
    );
    assert.equal(await prisma.record.count(), 3);
    assert.equal((await list({ filter: { sourceKeys: ['location_log'] } })).records.length, 1);
    assert.equal((await browse()).records.length, 2);
  } finally {
    await prisma.$disconnect();
    await scratch.drop();
    await rm(directory, { recursive: true, force: true });
  }
});
