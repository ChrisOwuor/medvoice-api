import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export type AudioSource = Buffer | NodeJS.ReadableStream;
export interface AudioStorage {
  save(key: string, source: AudioSource): Promise<{ storageKey: string; sizeBytes: number }>;
  getStream(key: string, range?: { start: number; end: number }): Readable;
  getSize(key: string): Promise<number>;
  getUrl(key: string): string;
}

const uploadDir = path.resolve(process.cwd(), 'uploads');
function localPath(key: string) {
  const resolved = path.resolve(uploadDir, key);
  if (!resolved.startsWith(`${uploadDir}${path.sep}`)) throw new Error('Invalid storage key');
  return resolved;
}

export const storage: AudioStorage = {
  async save(key, source) {
    await mkdir(uploadDir, { recursive: true });
    const destination = localPath(key);
    await mkdir(path.dirname(destination), { recursive: true });
    const stream = Buffer.isBuffer(source) ? Readable.from(source) : source;
    await pipeline(stream, createWriteStream(destination, { flags: 'wx' }));
    const { stat } = await import('node:fs/promises');
    return { storageKey: key, sizeBytes: (await stat(destination)).size };
  },
  getStream(key, range) { return createReadStream(localPath(key), range); },
  async getSize(key) { return (await stat(localPath(key))).size; },
  getUrl(key) { return `/recordings/${key}/audio`; },
};

// TODO: Add an AWS S3 adapter with the same save, getStream, and getUrl interface.
