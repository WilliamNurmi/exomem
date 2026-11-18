import { copyFile, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';

import { listFilesRecursively } from '../chat-exports/files';

// Notion's "Markdown & CSV" export names every page and folder
// "<Title> <32 hex id>" and links pages by those URL-encoded names. Staging
// rewrites the export into plain "<Title>.md" notes whose links still resolve,
// which the Markdown vault pipeline reads as is.
const NOTION_ID_PATTERN = /(?:%20| )[0-9a-f]{32}(?=\.md|\.csv|\/|$)/giu;
const MARKDOWN_LINK_TARGET_PATTERN = /\]\(([^)\s]+)\)/gu;
const STAGING_MARKER_FILE_NAME = '.exomem-notion-staging';

export interface NotionStagingResult {
  readonly stagingPath: string;
  readonly markdownFileCount: number;
}

export const stripNotionIds = (value: string): string => value.replace(NOTION_ID_PATTERN, '');

export const rewriteNotionMarkdown = (markdown: string): string =>
  markdown.replace(MARKDOWN_LINK_TARGET_PATTERN, (link, target: string) =>
    /^[a-z][a-z0-9+.-]*:/iu.test(target) ? link : `](${stripNotionIds(target)})`,
  );

const assertReplaceableStagingPath = async (stagingPath: string): Promise<void> => {
  const stagingStat = await stat(stagingPath).catch(() => undefined);

  if (stagingStat === undefined) {
    return;
  }

  const entries = stagingStat.isDirectory() ? await readdir(stagingPath) : undefined;

  if (entries === undefined || (entries.length > 0 && !entries.includes(STAGING_MARKER_FILE_NAME))) {
    throw new Error(
      `Refusing to replace "${stagingPath}": it exists and was not created as a Notion staging folder. Pass another --notes-staging-path.`,
    );
  }
};

const planStagedPaths = (
  exportPath: string,
  files: readonly string[],
): ReadonlyMap<string, string> => {
  const strippedCounts = files.reduce<Map<string, number>>((counts, file) => {
    const stripped = stripNotionIds(relative(exportPath, file));

    return counts.set(stripped, (counts.get(stripped) ?? 0) + 1);
  }, new Map());

  // Two pages with the same title in one folder keep their ids, so neither is lost.
  return new Map(
    files.map((file) => {
      const relativePath = relative(exportPath, file);
      const stripped = stripNotionIds(relativePath);

      return [file, strippedCounts.get(stripped) === 1 ? stripped : relativePath];
    }),
  );
};

export const stageNotionExport = async (input: {
  readonly exportPath: string;
  readonly stagingPath: string;
}): Promise<NotionStagingResult> => {
  const files = await listFilesRecursively(input.exportPath);
  const markdownFiles = files.filter((file) => file.toLowerCase().endsWith('.md'));

  if (markdownFiles.length === 0) {
    throw new Error(
      `No Markdown pages found under "${input.exportPath}". Export from Notion as "Markdown & CSV" and unzip it first.`,
    );
  }

  await assertReplaceableStagingPath(input.stagingPath);
  await rm(input.stagingPath, { recursive: true, force: true });
  await mkdir(input.stagingPath, { recursive: true });
  await writeFile(join(input.stagingPath, STAGING_MARKER_FILE_NAME), `${input.exportPath}\n`);

  const stagedPathByFile = planStagedPaths(input.exportPath, files);

  await files.reduce<Promise<void>>(async (previous, file) => {
    await previous;

    const stagedPath = join(input.stagingPath, stagedPathByFile.get(file) ?? relative(input.exportPath, file));

    await mkdir(dirname(stagedPath), { recursive: true });

    if (file.toLowerCase().endsWith('.md')) {
      await writeFile(stagedPath, rewriteNotionMarkdown(await readFile(file, 'utf8')));
    } else {
      await copyFile(file, stagedPath);
    }
  }, Promise.resolve());

  return { stagingPath: input.stagingPath, markdownFileCount: markdownFiles.length };
};
