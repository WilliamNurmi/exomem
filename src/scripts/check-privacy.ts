import { PrismaClient } from '@prisma/client';
import { execFileSync } from 'child_process';
import { existsSync, lstatSync, readFileSync } from 'fs';
import { resolve } from 'path';

import { REPOSITORY_ROOT } from '../config/repository-paths';
import {
  DenylistEntry,
  findPrivatePathFindings,
  findTextFindings,
  parseDenylist,
  PrivacyFinding,
} from '../privacy/tracked-files-check';
import { activePersonWhere } from '../query/soft-delete';

const DENYLIST_PATH = resolve(REPOSITORY_ROOT, 'private/pi-denylist.txt');
const DATABASE_NAMES_FLAG = '--database-names';
const SKIPPED_FILE_PATTERN = /(?:^|\/)(?:pnpm-lock\.yaml|uv\.lock)$|\.(?:png|jpe?g|gif|ico|pdf|zip)$/iu;
const MAX_SCANNED_FILE_BYTES = 2_000_000;
const USAGE = [
  'Usage:',
  '  pnpm check:privacy                    scan tracked files for private paths, home paths, emails and denylisted terms',
  `  pnpm check:privacy ${DATABASE_NAMES_FLAG}   also treat full names of people in your Exomem database as denylisted`,
].join('\n');

const main = async (): Promise<void> => {
  const flags = process.argv.slice(2);
  const unknownFlags = flags.filter((flag) => flag !== DATABASE_NAMES_FLAG);

  if (unknownFlags.length > 0) {
    throw new Error(`Unknown arguments: ${unknownFlags.join(' ')}\n${USAGE}`);
  }

  const denylist = [
    ...readDenylistFile(),
    ...(flags.includes(DATABASE_NAMES_FLAG) ? await readDatabaseNameEntries() : []),
  ];
  const trackedFiles = listTrackedFiles();
  const findings = [
    ...findPrivatePathFindings(trackedFiles),
    ...trackedFiles.filter(isScannableFile).flatMap((file) =>
      findTextFindings({ file, text: readFileSync(resolve(REPOSITORY_ROOT, file), 'utf8') }, denylist),
    ),
  ];

  if (findings.length > 0) {
    throw new Error(
      [
        `Privacy check failed: ${String(findings.length)} finding(s) in tracked files.`,
        ...findings.map(formatFinding),
        'Replace personal details with invented ones, or move the file under private/ (see AGENTS.md, "Privacy boundary").',
      ].join('\n'),
    );
  }

  process.stdout.write(
    `Privacy check passed: ${String(trackedFiles.length)} tracked files, ${String(denylist.length)} denylisted term(s).\n`,
  );
};

const listTrackedFiles = (): readonly string[] =>
  execFileSync('git', ['ls-files', '-z'], { cwd: REPOSITORY_ROOT, encoding: 'utf8' })
    .split('\0')
    .filter((file) => file.length > 0);

// Regular files only: tracked symlinks and submodule entries have no text of their own.
const isScannableFile = (file: string): boolean => {
  const path = resolve(REPOSITORY_ROOT, file);

  if (SKIPPED_FILE_PATTERN.test(file) || !existsSync(path)) {
    return false;
  }

  const stats = lstatSync(path);

  return stats.isFile() && stats.size <= MAX_SCANNED_FILE_BYTES;
};

const readDenylistFile = (): readonly DenylistEntry[] => {
  if (!existsSync(DENYLIST_PATH)) {
    process.stdout.write(
      'No private/pi-denylist.txt: only the generic checks ran. List real names, handles and hostnames there, one per line.\n',
    );

    return [];
  }

  return parseDenylist(readFileSync(DENYLIST_PATH, 'utf8'));
};

// Full names only: single first names collide with the invented people in fixtures.
const readDatabaseNameEntries = async (): Promise<readonly DenylistEntry[]> => {
  const prisma = new PrismaClient();

  try {
    const people = await prisma.person.findMany({
      where: activePersonWhere(),
      select: { displayName: true },
    });

    return people
      .map((person) => person.displayName?.trim() ?? '')
      .filter((name) => /\S\s+\S/u.test(name))
      .map((term) => ({ term, allowedPathPrefixes: [] }));
  } finally {
    await prisma.$disconnect();
  }
};

const formatFinding = (finding: PrivacyFinding): string =>
  `  [${finding.rule}] ${finding.file}${finding.line === null ? '' : `:${String(finding.line)}`}  ${finding.match}`;

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
