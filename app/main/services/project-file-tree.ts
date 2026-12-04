import { createHash, randomUUID, type Hash } from "node:crypto";
import type { Dir } from "node:fs";
import { opendir, stat } from "node:fs/promises";
import path from "node:path";
import type { ProjectDirectoryPage, ProjectDirectoryRequest, ProjectFileEntry } from "../../shared/project-files";
import { isPathWithinDirectory } from "../utils/paths";

const pageSize = 256;
const idleMs = 5 * 60_000;
const maxIdleReaders = 64;
const nameOrder = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

interface DirectoryReader {
  owner: number;
  directory: string;
  revision: string;
  reader: Dir;
  emitted: number;
  digest: Hash;
  buffered?: ProjectFileEntry;
  timer?: NodeJS.Timeout;
}

export class ProjectFileTree {
  private readonly readers = new Map<string, DirectoryReader>();

  async page(
    owner: number, directory: string, realDirectory: string,
    protectedPaths: readonly string[], request: ProjectDirectoryRequest,
  ): Promise<ProjectDirectoryPage> {
    const saved = request.cursor ? this.take(owner, request.cursor, directory) : undefined;
    const bookmark = request.cursor && !saved ? request.bookmark : undefined;
    if (request.cursor && !saved && !bookmark) return { nodes: [], restart: true };

    let reader = saved;
    let keep = false;
    try {
      const info = await stat(realDirectory, { bigint: true });
      if (!info.isDirectory()) return request.cursor ? { nodes: [], restart: true } : { nodes: [] };
      const revision = [info.dev, info.ino, info.mtimeNs, info.ctimeNs].join(":");
      if ((saved && saved.revision !== revision) || (bookmark && bookmark.revision !== revision))
        return { nodes: [], restart: true };
      if (!request.cursor && revision === request.revision) return { nodes: [], revision, unchanged: true };
      reader ??= {
        owner, directory, revision, reader: await opendir(realDirectory, { bufferSize: pageSize }),
        emitted: 0, digest: createHash("sha256"),
      };
      const stream = reader;
      async function nextVisible(): Promise<ProjectFileEntry | undefined> {
        for (let entry = await stream.reader.read(); entry; entry = await stream.reader.read()) {
          if (protectedPaths.some(root => isPathWithinDirectory(root, path.join(realDirectory, entry.name)))) continue;
          return { name: entry.name, path: path.join(directory, entry.name), isDirectory: entry.isDirectory() };
        }
      }
      const remember = (node: ProjectFileEntry) => {
        stream.digest.update(node.isDirectory ? "d" : "f").update(node.name).update("\0");
        stream.emitted++;
      };
      if (bookmark) {
        // A reader may have expired while its emitted rows are still in the window cache.
        while (stream.emitted < bookmark.count) {
          const node = await nextVisible();
          if (!node) return { nodes: [], restart: true };
          remember(node);
        }
        if (stream.digest.copy().digest("hex") !== bookmark.digest) return { nodes: [], restart: true };
      }

      const nodes: ProjectFileEntry[] = reader.buffered ? [reader.buffered] : [];
      reader.buffered = undefined;
      while (nodes.length <= pageSize) {
        const node = await nextVisible();
        if (!node) break;
        nodes.push(node);
      }
      if (nodes.length <= pageSize) {
        // A complete single page can be sorted without moving rows already shown.
        if (!request.cursor) nodes.sort((a, b) => Number(b.isDirectory) - Number(a.isDirectory) || nameOrder.compare(a.name, b.name));
        return { nodes, revision };
      }
      reader.buffered = nodes.pop();
      for (const node of nodes) remember(node);
      const cursor = randomUUID();
      this.readers.set(cursor, reader);
      reader.timer = setTimeout(() => { void this.release(owner, cursor); }, idleMs);
      reader.timer.unref();
      keep = true;
      if (this.readers.size > maxIdleReaders) {
        const oldest = this.readers.entries().next().value;
        if (oldest) await this.release(oldest[1].owner, oldest[0]);
      }
      return { nodes, revision, cursor, bookmark: { revision, count: reader.emitted, digest: reader.digest.copy().digest("hex") } };
    } catch (error) {
      if (["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? ""))
        return request.cursor ? { nodes: [], restart: true } : { nodes: [] };
      throw error;
    } finally {
      if (reader && !keep) await reader.reader.close().catch(() => {});
    }
  }

  private take(owner: number, cursor: string, directory?: string): DirectoryReader | undefined {
    const reader = this.readers.get(cursor);
    if (!reader || reader.owner !== owner || (directory && directory !== reader.directory)) return undefined;
    this.readers.delete(cursor);
    clearTimeout(reader.timer);
    return reader;
  }

  async release(owner: number, cursor: string): Promise<void> {
    await this.take(owner, cursor)?.reader.close().catch(() => {});
  }

  async releaseOwner(owner: number): Promise<void> {
    await Promise.all([...this.readers].filter(([, reader]) => reader.owner === owner)
      .map(([cursor]) => this.release(owner, cursor)));
  }
}
