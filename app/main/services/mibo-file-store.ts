import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, open, rename, rm } from 'node:fs/promises';
import path from 'node:path';

// Only for consumers that materialize the whole file (legacy RPC, previews and model inputs).
export const maxMiBoInlineBytes = 20 * 1024 * 1024;
export interface MiBoFileReceipt {
  id: string;
  owner: string;
  name: string;
  size: number;
  sha256: string;
  /** Host-private path. Never serialize this field to clients. */
  path: string;
}
export type MiBoFileInput = Pick<MiBoFileReceipt, 'id' | 'owner' | 'name'>;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function syncDirectory(directory: string): Promise<void> {
  // Windows does not expose directory fsync through Node's open API.
  if (process.platform === 'win32') return;
  const handle = await open(directory, 'r');
  try { await handle.sync(); } finally { await handle.close(); }
}

/** Storage only: callers authenticate and authorize the owner before receiving or downloading. */
export class MiBoFileStore {
  constructor(private readonly root: string) {}

  get(id: string): MiBoFileReceipt | undefined {
    if (!uuid.test(id)) return undefined;
    const directory = path.join(this.root, id.toLowerCase());
    try {
      const data = JSON.parse(readFileSync(path.join(directory, 'receipt.json'), 'utf8')) as MiBoFileReceipt;
      const blob = path.join(directory, 'blob');
      const stat = lstatSync(blob);
      if (data.id !== id.toLowerCase() || typeof data.owner !== 'string' || !data.owner
        || typeof data.name !== 'string' || !this.validName(data.name)
        || !Number.isSafeInteger(data.size) || data.size < 0
        || !/^[0-9a-f]{64}$/.test(data.sha256) || !stat.isFile() || stat.size !== data.size) {
        throw new Error('Invalid MiBo file receipt');
      }
      return { ...data, path: blob };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    }
  }

  private validName(name: string): boolean {
    return name.length > 0 && name.length <= 255 && name !== '.' && name !== '..'
      && !/[\\/\x00-\x1f\x7f]/.test(name);
  }

  async receive(input: MiBoFileInput, source: AsyncIterable<Uint8Array>, signal?: AbortSignal,
    expected?: {size:number;sha256?:string}): Promise<MiBoFileReceipt> {
    if (!uuid.test(input.id) || !input.owner || !this.validName(input.name)) {
      throw new Error('Invalid MiBo file metadata');
    }
    signal?.throwIfAborted();
    const id = input.id.toLowerCase();
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    const staging = await mkdtemp(path.join(this.root, `.upload-${randomUUID()}-`));
    try {
      const hash = createHash('sha256');
      let size = 0;
      const handle = await open(path.join(staging, 'blob'), 'wx', 0o600);
      try {
        for await (const chunk of source) {
          signal?.throwIfAborted();
          size += chunk.byteLength;
          if (!Number.isSafeInteger(size) || (expected && size > expected.size)) throw new Error("交付文件内容已变化。");
          hash.update(chunk);
          // FileHandle.write may perform a short write.
          let offset = 0;
          while (offset < chunk.byteLength) {
            const { bytesWritten } = await handle.write(chunk, offset, chunk.byteLength - offset);
            if (!bytesWritten) throw new Error('MiBo file write made no progress');
            offset += bytesWritten;
          }
        }
        signal?.throwIfAborted();
        await handle.sync();
      } finally { await handle.close(); }
      const data = { id, owner: input.owner, name: input.name, size, sha256: hash.digest('hex') };
      if (expected && (data.size !== expected.size || (expected.sha256 && data.sha256 !== expected.sha256))) {
        throw new Error("交付文件内容已变化。");
      }
      const metadata = await open(path.join(staging, 'receipt.json'), 'wx', 0o600);
      try { await metadata.writeFile(JSON.stringify(data)); await metadata.sync(); }
      finally { await metadata.close(); }
      await syncDirectory(staging);
      signal?.throwIfAborted();
      const existing = this.get(id);
      if (existing) return this.match(existing, data);
      // Publishing the directory makes metadata and blob visible as one unit.
      try { await rename(staging, path.join(this.root, id)); }
      catch (error) {
        const winner = this.get(id);
        if (winner) return this.match(winner, data);
        throw error;
      }
      await syncDirectory(this.root);
      return { ...data, path: path.join(this.root, id, 'blob') };
    } finally {
      // Only this request's disposable upload directory; never a published file.
      await rm(staging, { recursive: true, force: true });
    }
  }

  private match(existing: MiBoFileReceipt, candidate: Omit<MiBoFileReceipt, 'path'>): MiBoFileReceipt {
    if (existing.owner !== candidate.owner || existing.name !== candidate.name
      || existing.size !== candidate.size || existing.sha256 !== candidate.sha256) {
      throw new Error('MiBo file id conflicts with an existing receipt');
    }
    return existing;
  }
}
