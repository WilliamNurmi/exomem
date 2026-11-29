import { execFile, spawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { stat, readdir } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const ZIP_LIST_MAX_BUFFER_BYTES = 1024 * 1024 * 64;

export const listZipEntries = async (
  archivePath: string,
): Promise<readonly string[]> => {
  const { stdout } = await execFileAsync('unzip', ['-Z1', archivePath], {
    maxBuffer: ZIP_LIST_MAX_BUFFER_BYTES,
    encoding: 'utf8',
  });

  return stdout
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
};

export const readZipTextFile = async (
  archivePath: string,
  archiveEntryPath: string,
): Promise<string> => {
  const buffer = await readZipEntryBuffer(archivePath, archiveEntryPath);
  return buffer.toString('utf8');
};

export const readZipBinaryFile = async (
  archivePath: string,
  archiveEntryPath: string,
): Promise<Buffer> => {
  return readZipEntryBuffer(archivePath, archiveEntryPath);
};

export async function copyZipEntry(archivePath: string, entry: string, destination: string) {
  const unzip = spawn('unzip', ['-p', archivePath, entry], { stdio: ['ignore', 'pipe', 'ignore'] });
  const closed = new Promise<void>((resolve, reject) => {
    unzip.on('error', reject);
    unzip.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error('Could not unpack the nested ZIP. Check the original archive.'));
    });
  });
  try {
    await Promise.all([
      closed,
      pipeline(unzip.stdout, createWriteStream(destination, { flags: 'wx', mode: 0o600 })),
    ]);
  } finally {
    unzip.kill();
  }
}

export const listZipArchivePaths = async (
  sourceDirectoryPath: string,
): Promise<readonly string[]> => {
  const fileNames = await readdir(sourceDirectoryPath);

  return fileNames
    .filter((fileName) => fileName.endsWith('.zip'))
    .map((fileName) => join(sourceDirectoryPath, fileName))
    .sort((left, right) => left.localeCompare(right));
};

export const resolveArchivePath = async (
  sourceDirectoryPath: string,
  archivePath: string,
): Promise<string> => {
  if (isAbsolute(archivePath)) {
    await ensureFileExists(archivePath);
    return archivePath;
  }

  const candidates = [join(sourceDirectoryPath, archivePath), archivePath];

  const resolved = (
    await Promise.all(
      candidates.map(async (candidate) => {
        try {
          await ensureFileExists(candidate);
          return candidate;
        } catch {
          return null;
        }
      }),
    )
  ).find((candidate): candidate is string => candidate !== null);

  if (resolved !== undefined) {
    return resolved;
  }

  throw new Error(
    `Could not resolve archive path "${archivePath}" relative to current directory or "${sourceDirectoryPath}".`,
  );
};

const ensureFileExists = async (path: string): Promise<void> => {
  const stats = await stat(path);

  if (!stats.isFile()) {
    throw new Error(`Expected a file at "${path}".`);
  }
};

const readZipEntryBuffer = async (
  archivePath: string,
  archiveEntryPath: string,
): Promise<Buffer> =>
  new Promise<Buffer>((resolve, reject) => {
    const unzipProcess = spawn('unzip', ['-p', archivePath, archiveEntryPath], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];

    unzipProcess.stdout.on('data', (chunk: Buffer | string) => {
      stdoutChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    });
    unzipProcess.stderr.on('data', (chunk: Buffer | string) => {
      stderrChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    });
    unzipProcess.on('error', reject);
    unzipProcess.on('close', (code, signal) => {
      if (code === 0) {
        resolve(Buffer.concat(stdoutChunks));
        return;
      }

      const stderr = Buffer.concat(stderrChunks).toString('utf8').trim();
      const exitReason =
        signal === null ? `exit code ${code ?? 'unknown'}` : `signal ${signal}`;
      reject(
        new Error(
          `Failed to read zip entry "${archiveEntryPath}" from "${archivePath}" (${exitReason})${stderr.length === 0 ? '' : `: ${stderr}`}.`,
        ),
      );
    });
  });
