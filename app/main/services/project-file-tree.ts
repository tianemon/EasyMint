import { randomUUID } from "node:crypto";
import type { Dir } from "node:fs";
import { opendir, stat } from "node:fs/promises";
import path from "node:path";
import type { ProjectDirectoryPage, ProjectDirectoryRequest, ProjectFileEntry } from "../../shared/project-files";
import { isWithin } from "./permission/access-policy";

const pageSize = 256;
const idleMs = 5 * 60_000;
const maxIdleReaders = 64;
const nameOrder = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

interface DirectoryReader {
  owner: number;
  directory: string;
  revision: string;
  reader: Dir;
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
    if (request.cursor && !saved) return { nodes: [], restart: true };

    let reader = saved;
    let keep = false;
    try {
      const info = await stat(realDirectory, { bigint: true });
      if (!info.isDirectory()) return saved ? { nodes: [], restart: true } : { nodes: [] };
      const revision = [info.dev, info.ino, info.mtimeNs, info.ctimeNs].join(":");
      if (saved && saved.revision !== revision) return { nodes: [], restart: true };
      if (!saved && revision === request.revision) return { nodes: [], revision, unchanged: true };
      reader ??= { owner, directory, revision, reader: await opendir(realDirectory) };

      const nodes: ProjectFileEntry[] = reader.buffered ? [reader.buffered] : [];
      reader.buffered = undefined;
      while (nodes.length <= pageSize) {
        const entry = await reader.reader.read();
        if (!entry) break;
        if (protectedPaths.some(root => isWithin(root, path.join(realDirectory, entry.name)))) continue;
        nodes.push({ name: entry.name, path: path.join(directory, entry.name), isDirectory: entry.isDirectory() });
      }
      if (nodes.length <= pageSize) {
        // A complete single page can be sorted without moving rows already shown.
        if (!saved) nodes.sort((a, b) => Number(b.isDirectory) - Number(a.isDirectory) || nameOrder.compare(a.name, b.name));
        return { nodes, revision };
      }
      reader.buffered = nodes.pop();
      const cursor = randomUUID();
      this.readers.set(cursor, reader);
      reader.timer = setTimeout(() => { void this.release(owner, cursor); }, idleMs);
      reader.timer.unref();
      keep = true;
      if (this.readers.size > maxIdleReaders) {
        const oldest = this.readers.entries().next().value;
        if (oldest) await this.release(oldest[1].owner, oldest[0]);
      }
      return { nodes, revision, cursor };
    } catch (error) {
      if (["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? ""))
        return saved ? { nodes: [], restart: true } : { nodes: [] };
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
