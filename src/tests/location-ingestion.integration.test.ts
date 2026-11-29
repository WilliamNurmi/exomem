import { strict as assert } from 'node:assert';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { runIngestion } from '../ingestion/core/run-ingestion';
import { locationIngestor } from '../ingestion/location/ingester';
import { sha256Hex } from '../ingestion/shared/hash';
import { createGetService } from '../query/get-service';
import { createListRecordsService } from '../query/list-records-service';

import { createScratchDatabaseContext } from './support/scratch-database';

void test('overlapping exports preserve identity and evidence through retries and concurrent drops', async (t) => {
  const scratch = createScratchDatabaseContext(`exomem_test_location_${process.pid}`);
  const ready = await scratch.provision();
  if (ready.kind === 'skip') {
    t.skip(ready.reason);
    return;
  }
  const prisma = scratch.createClient();
  const directory = await mkdtemp(join(tmpdir(), 'location-test-'));
  const run = (inputPath: string, dryRun = false) =>
    runIngestion(prisma, locationIngestor, { inputPath }, { inputPath, dryRun });
  const list = createListRecordsService({ prisma });
  const get = createGetService({ prisma });
  const filter = { sourceKeys: ['location_log'] };
  const first = {
    dateAndTimeUTC: '2025-01-01T01:00:00+0100',
    latitude: 12.345678901234567,
    longitude: -2,
  };
  const later = { ...first, dateAndTimeUTC: '2025-01-01T02:00:00+0100' };
  const jsonPath = join(directory, 'example.json');
  const gpxPath = join(directory, 'example.gpx');
  const json = '\uFEFF' + JSON.stringify([first, later, later]) + '\r\n';
  const xml =
    '<gpx xmlns="http://www.topografix.com/GPX/1/1" version="1.1"><trk><trkseg>' +
    '<trkpt lat="12.345678901234567" lon="-2.0"><time>2025-01-01T00:00:00Z</time></trkpt></trkseg></trk></gpx>';
  try {
    await writeFile(jsonPath, json);
    await writeFile(gpxPath, xml);
    await run(directory, true);
    assert.deepEqual(
      await Promise.all([
        prisma.record.count(),
        prisma.rawItem.count(),
        prisma.recordLocation.count(),
      ]),
      [0, 0, 0]
    );

    await run(jsonPath);
    const initial = await list({ filter, sort: 'occurredAt_asc', limit: 1 });
    const id = initial.records[0].id;
    assert.equal(initial.records[0].modality, 'LOCATION');
    assert.ok(initial.nextCursor);
    assert.equal(
      (await list({ filter, sort: 'occurredAt_asc', cursor: initial.nextCursor })).records[0]
        .occurredAt,
      '2025-01-01T01:00:00.000Z'
    );
    const open = () =>
      get({ target: { ref: { id } }, include: { locations: true, rawProvenance: true } });
    const initialVersion = (await open()).version.id;
    await Promise.all([run(gpxPath), run(jsonPath)]);
    const observed = await open();
    assert.equal(observed.version.id, initialVersion);
    assert.match(observed.text ?? '', /Latitude 12\.345678901234567, longitude -2/u);
    assert.deepEqual(observed.related?.locations, [
      { latitude: 12.345678901234567, longitude: -2, capturedAt: '2025-01-01T00:00:00.000Z' },
    ]);
    assert.deepEqual(
      observed.related.rawProvenance?.rawItems?.map((row) => row.sha256).sort(),
      [sha256Hex(json), sha256Hex(xml)].sort()
    );
    const original = await prisma.rawItem.findFirstOrThrow({ where: { sha256: sha256Hex(json) } });
    assert.deepEqual(Buffer.from(original.textPayload ?? ''), await readFile(jsonPath));
    assert.equal(
      (
        await list({
          filter: {
            ...filter,
            location: { capturedAt: { gte: '2025-01-01T00:01:00Z', lte: '2025-01-01T00:59:00Z' } },
          },
        })
      ).records.length,
      0
    );

    await writeFile(join(directory, 'renamed.json'), json);
    await writeFile(
      join(directory, 'extension.json'),
      JSON.stringify([later, { ...first, latitude: 2 }, first])
    );
    await run(directory);
    await run(gpxPath);
    assert.deepEqual(
      await Promise.all([
        prisma.record.count(),
        prisma.recordVersion.count(),
        prisma.recordLocation.count(),
        prisma.rawItem.count(),
        prisma.recordVersionRawItem.count(),
        prisma.textChunk.count(),
      ]),
      [3, 3, 3, 3, 6, 0]
    );

    // A legacy signature forces a new version. A failed location write must leave the current version intact.
    await prisma.recordVersion.update({
      where: { id: initialVersion },
      data: { metadata: { content_signature_v1: 'earlier-normalization' } },
    });
    await prisma.$executeRawUnsafe(
      'ALTER TABLE record_locations ADD CONSTRAINT reject_new_location CHECK (false) NOT VALID'
    );
    await assert.rejects(run(gpxPath));
    assert.equal((await open()).version.id, initialVersion);
    assert.equal(await prisma.recordVersion.count(), 3);
    await prisma.$executeRawUnsafe(
      'ALTER TABLE record_locations DROP CONSTRAINT reject_new_location'
    );
    await run(gpxPath);
    const revised = await open();
    assert.equal(revised.version.version, 2);
    assert.equal(revised.related?.rawProvenance?.rawItems?.length, 3);
    assert.deepEqual(revised.related.locations, observed.related.locations);
    await run(directory);
    assert.equal(await prisma.recordVersion.count(), 4);

    await writeFile(join(directory, 'bad.json'), JSON.stringify([{ ...first, latitude: 99 }]));
    await assert.rejects(run(directory), /bad.json, row 1/u);
    assert.equal(await prisma.rawItem.count(), 3);
  } finally {
    await prisma.$disconnect();
    await scratch.drop();
    await rm(directory, { recursive: true, force: true });
  }
});
