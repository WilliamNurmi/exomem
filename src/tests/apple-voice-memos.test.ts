import { strict as assert } from 'node:assert';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { readEmbeddedTranscript } from '../ingestion/apple-voice-memos/movie';
import { parseEmbeddedTranscript } from '../ingestion/apple-voice-memos/transcript';

const atom = (type: string, payload: Buffer): Buffer => {
  const header = Buffer.alloc(8);
  header.writeUInt32BE(payload.length + header.length);
  header.write(type, 4, 'latin1');
  return Buffer.concat([header, payload]);
};

void test('reads track and media user data, keyed QTA metadata, and rejects damaged atoms', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'voice-memos-movie-'));
  try {
    const raw = JSON.stringify({ attributedString: { runs: ['Plant ', 0, 'basil.', 1] } });
    const json = Buffer.from(raw);
    const udta = atom('udta', atom('tsrp', json));
    const file = join(dir, 'example.m4a');
    const count = Buffer.alloc(8);
    count.writeUInt32BE(2, 4);
    const keys = atom(
      'keys',
      Buffer.concat([
        count,
        atom('mdta', Buffer.from('example')),
        atom('mdta', Buffer.from('com.apple.VoiceMemos.tsrp')),
      ])
    );
    const item = atom('\0\0\0\x02', atom('data', Buffer.concat([Buffer.alloc(8), json])));
    const meta = Buffer.concat([keys, atom('ilst', item)]);
    for (const child of [
      udta,
      atom('mdia', udta),
      atom('meta', meta),
      atom('meta', Buffer.concat([Buffer.alloc(4), meta])),
    ]) {
      await writeFile(
        file,
        Buffer.concat([
          atom('mdat', Buffer.from('tsrp is audio here')),
          atom('moov', atom('trak', child)),
        ])
      );
      assert.equal(readEmbeddedTranscript(file), raw);
    }
    assert.equal(parseEmbeddedTranscript(raw).text, 'Plant basil.');
    assert.equal(parseEmbeddedTranscript('{"attributedString":""}').text, '');
    assert.throws(
      () => parseEmbeddedTranscript('{"attributedString":{"runs":["a",0,1,1]}}'),
      /runs/u
    );
    await writeFile(file, Buffer.from([0, 0, 0, 255, 109, 111, 111, 118]));
    assert.throws(() => readEmbeddedTranscript(file), /QuickTime atom/u);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
