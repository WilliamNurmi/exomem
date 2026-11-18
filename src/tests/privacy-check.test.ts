import { strict as assert } from 'node:assert';
import test from 'node:test';

import {
  findPrivatePathFindings,
  findTextFindings,
  isPrivatePath,
  parseDenylist,
} from '../privacy/tracked-files-check';

void test('private zones are flagged while placeholders and the example env file are allowed', () => {
  assert.equal(isPrivatePath('private/roadmap.md'), true);
  assert.equal(isPrivatePath('local/logs/link.log'), true);
  assert.equal(isPrivatePath('plans/1-example.md'), true);
  assert.equal(isPrivatePath('data/obsidian/My Note.md'), true);
  assert.equal(isPrivatePath('data/facebook/export.zip'), true);
  assert.equal(isPrivatePath('.env'), true);
  assert.equal(isPrivatePath('.env.demo'), true);

  assert.equal(isPrivatePath('data/README.md'), false);
  assert.equal(isPrivatePath('data/obsidian/.gitkeep'), false);
  assert.equal(isPrivatePath('.env.example'), false);
  assert.equal(isPrivatePath('docs/sources/obsidian/obsidian.md'), false);
  assert.equal(isPrivatePath('src/demo/corpus/obsidian/Home.md'), false);

  assert.deepEqual(findPrivatePathFindings(['src/index.ts', 'plans/1-example.md']), [
    { rule: 'private-path', file: 'plans/1-example.md', line: null, match: 'plans/1-example.md' },
  ]);
});

// Assembled at runtime so this file itself passes the check it tests.
const REAL_LOOKING_HOME_PATH = ['', 'Users', 'jdoe'].join('/');
const REAL_LOOKING_EMAIL = ['jane.doe', 'gmail.com'].join('@');

void test('real home paths and non-placeholder emails are flagged', () => {
  const findings = findTextFindings(
    {
      file: 'docs/example.md',
      text: [
        'cd /Users/tester/Recordings',
        `cd ${REAL_LOOKING_HOME_PATH}/Vault`,
        'mail sam@example.com or hello@exomem.io',
        `mail ${REAL_LOOKING_EMAIL}`,
        'scoped packages like @types/node are not emails',
      ].join('\n'),
    },
    [],
  );

  assert.deepEqual(
    findings.map((finding) => [finding.rule, finding.line, finding.match]),
    [
      ['home-path', 2, REAL_LOOKING_HOME_PATH],
      ['email', 4, REAL_LOOKING_EMAIL],
    ],
  );
});

void test('denylisted terms match whole terms case-insensitively and honour allowed paths', () => {
  const denylist = parseDenylist(
    ['# real people', 'Jane Doe | LICENSE', 'Mäkelä', '', 'janes-macbook'].join('\n'),
  );

  assert.deepEqual(denylist, [
    { term: 'Jane Doe', allowedPathPrefixes: ['LICENSE'] },
    { term: 'Mäkelä', allowedPathPrefixes: [] },
    { term: 'janes-macbook', allowedPathPrefixes: [] },
  ]);

  assert.deepEqual(findTextFindings({ file: 'LICENSE', text: 'Copyright jane doe' }, denylist), []);
  assert.deepEqual(
    findTextFindings({ file: 'src/tests/example.test.ts', text: 'author: "JANE DOE"\nMäkelän talo\nssh janes-macbook' }, denylist).map(
      (finding) => [finding.line, finding.match],
    ),
    [
      [1, 'Jane Doe'],
      [3, 'janes-macbook'],
    ],
  );
  assert.equal(
    findTextFindings({ file: 'docs/example.md', text: 'Mäkelä'.normalize('NFD') }, denylist).length,
    1,
    'NFD-stored text matches an NFC term',
  );
});
