import { randomUUID, createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MiBoFileStore } from './mibo-file-store';

describe('MiBoFileStore', () => {
  let root: string;
  let store: MiBoFileStore;
  const source = async function* (text: string) { yield Buffer.from(text); };
  const input = () => ({ id: randomUUID(), owner: 'synthetic-request', name: 'test.txt' });
  beforeEach(async () => { root = await mkdtemp(path.join(os.tmpdir(), 'mibo-file-test-')); store = new MiBoFileStore(root); });
  afterEach(async () => { await rm(root, { recursive: true, force: true }); });

  it('commits exact bytes and metadata, recoverable after restart', async () => {
    const meta = input();
    const receipt = await store.receive(meta, source('hello 文件'));
    expect(receipt.sha256).toBe(createHash('sha256').update('hello 文件').digest('hex'));
    expect(await readFile(receipt.path, 'utf8')).toBe('hello 文件');
    expect(new MiBoFileStore(root).get(meta.id)).toEqual(receipt);
    expect(await readdir(root)).toEqual([meta.id]);
  });
  it('deduplicates an identical retry and rejects payload/owner/name conflicts', async () => {
    const meta = input();
    const first = await store.receive(meta, source('one'));
    expect(await store.receive(meta, source('one'))).toEqual(first);
    await expect(store.receive(meta, source('two'))).rejects.toThrow('conflicts');
    await expect(store.receive({ ...meta, owner: 'other' }, source('one'))).rejects.toThrow('conflicts');
    await expect(store.receive({ ...meta, name: 'other.txt' }, source('one'))).rejects.toThrow('conflicts');
    expect(await readdir(root)).toEqual([meta.id]);
  });
  it('deduplicates simultaneous receives without replacing the winner', async () => {
    const meta = input();
    const receipts = await Promise.all([store.receive(meta, source('one')), store.receive(meta, source('one'))]);
    expect(receipts[0]).toEqual(receipts[1]);
    expect(await readdir(root)).toEqual([meta.id]);
  });
  it('does not publish a failed stream or retain its partial file', async () => {
    const meta = input();
    async function* broken() { yield Buffer.from('partial'); throw new Error('disconnected'); }
    await expect(store.receive(meta, broken())).rejects.toThrow('disconnected');
    expect(store.get(meta.id)).toBeUndefined();
    expect(await readdir(root)).toEqual([]);
  });
  it('does not expose an upload before commit', async () => {
    const meta = input();
    async function* checked() { yield Buffer.from('first'); expect(store.get(meta.id)).toBeUndefined(); yield Buffer.from('last'); }
    await store.receive(meta, checked());
    expect(store.get(meta.id)?.size).toBe(9);
  });
  it('rejects a changed length or digest before committing any bytes', async () => {
    const meta = input();
    for (const expected of [{size:2}, {size:4}, {size:3,sha256:'0'.repeat(64)}]) {
      await expect(store.receive(meta,source('abc'),undefined,expected)).rejects.toThrow('内容已变化');
    }
    expect(store.get(meta.id)).toBeUndefined();
    expect(await readdir(root)).toEqual([]);
  });
  it('cleans aborted streams and accepts zero-length files', async () => {
    const meta = input(); const controller = new AbortController();
    async function* aborted() { yield Buffer.from('first'); controller.abort(); yield Buffer.from('last'); }
    await expect(store.receive(meta, aborted(), controller.signal)).rejects.toThrow();
    expect(await readdir(root)).toEqual([]);
    expect((await store.receive(meta, source(''))).size).toBe(0);
  });
  it('rejects traversal identifiers and filenames', async () => {
    expect(store.get('../bad')).toBeUndefined();
    await expect(store.receive({ ...input(), id: '../bad' }, source('x'))).rejects.toThrow('metadata');
    for (const name of ['../bad', 'dir/file', 'dir\\file', '.', '..', 'bad\nname']) {
      await expect(store.receive({ ...input(), name }, source('x'))).rejects.toThrow('metadata');
    }
    expect(await readdir(root)).toEqual([]);
  });
});
