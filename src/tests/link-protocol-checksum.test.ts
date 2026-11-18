import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { REPOSITORY_ROOT } from '../config/repository-paths';

// exomem-cloud carries a verbatim copy of src/link/protocol.ts and pins the same
// digest. When this test fails: review the change, copy the file to
// ../exomem-cloud/src/link/protocol.ts and update the digest in both repositories.
const PINNED_PROTOCOL_SHA256 = '14ca8856b73ea92940d99e089a673f2028b8c7fc83875920675ad69f4182cc4a';

void test('the link protocol file matches the digest pinned in both repositories', () => {
  const digest = createHash('sha256')
    .update(readFileSync(join(REPOSITORY_ROOT, 'src/link/protocol.ts')))
    .digest('hex');

  assert.equal(digest, PINNED_PROTOCOL_SHA256);
});
