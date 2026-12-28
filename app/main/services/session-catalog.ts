import path from "node:path";
import { lstat, readdir } from "node:fs/promises";
import { sessionRevision } from "./session-revision";
import { scanSidebarSession, type SidebarSession } from "./session-preview";

/** Cached rows are only a view of the directory. Every use revalidates its
 * identity. Authoritative opens and the session tree stay with SessionManager. */
const catalogs = new Map<string, SessionCatalog>();
const idleMs = 5 * 60_000;

export async function sidebarSessions(cwd: string, dir: string, id?: string) {
  const root = path.resolve(cwd);
  const key = JSON.stringify([root, dir]);
  let catalog = catalogs.get(key);
  if (!catalog) {
    catalog = new SessionCatalog(dir, () => catalogs.delete(key));
    catalogs.set(key, catalog);
  }
  return catalog.read(id);
}

async function revision(file: string, directory = false) {
  try {
    const stat = await lstat(file, { bigint: true });
    if (directory ? !stat.isDirectory() : !stat.isFile()) return;
    return sessionRevision(stat);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

class SessionCatalog {
  private readonly idle: NodeJS.Timeout;
  private byFile = new Map<string, SidebarSession>();
  private byId = new Map<string, SidebarSession[]>();
  private directoryRevision?: string;
  private pending?: Promise<SidebarSession[]>;

  constructor(
    private dir: string,
    release: () => void,
  ) {
    this.idle = setTimeout(release, idleMs);
    this.idle.unref?.();
  }

  async read(id?: string): Promise<SidebarSession[]> {
    this.idle.refresh();
    // A creation/rename notification can arrive after an in-flight readdir.
    // Reuse the rows it populated, then check the new request against disk.
    // Waiters share the next check and only changed journals need parsing.
    if (this.pending) await this.pending;
    // An append does not change the parent directory timestamp. Validate the
    // actual file too. Creation, replacement and rename invalidate the fast path.
    const matches = id ? this.byId.get(id) : undefined;
    if (!this.pending && matches?.length === 1 && this.directoryRevision) {
      const row = matches[0];
      const [directory, file] = await Promise.all([revision(this.dir, true), revision(row.path)]);
      if (
        directory &&
        directory === this.directoryRevision &&
        file === row.revision &&
        this.byId.get(row.id) === matches
      )
        return [row];
    }

    const current = (this.pending ??= this.scan().finally(() => {
      this.pending = undefined;
    }));
    const rows = await current;
    return id === undefined ? rows : rows.filter((row) => row.id === id);
  }

  private async scan() {
    const generation = await revision(this.dir, true);
    if (!generation) {
      this.byFile.clear();
      this.byId.clear();
      this.directoryRevision = undefined;
      return [];
    }
    const names = (await readdir(this.dir, { withFileTypes: true }))
      .filter((item) => item.isFile() && item.name.endsWith(".jsonl"))
      .map((item) => item.name)
      .sort((a, b) => b.localeCompare(a));
    const rows: Array<SidebarSession | undefined> = new Array(names.length);
    let next = 0;
    const read = async () => {
      while (next < names.length) {
        const i = next++,
          file = path.join(this.dir, names[i]);
        try {
          const stamp = await revision(file);
          if (!stamp) continue;
          const cached = this.byFile.get(file);
          if (cached?.revision === stamp) {
            rows[i] = cached;
            continue;
          }
          let { info } = await scanSidebarSession(file);
          if (!info) continue;
          const after = await revision(file);
          if (!after) continue;
          if (info.revision !== after) {
            // An active chat can append while its preview is being read. Retry
            // the affected file only. Never promote stale bytes to a new stamp.
            info = (await scanSidebarSession(file)).info;
            if (!info || info.revision !== (await revision(file))) continue;
          }
          rows[i] = info;
        } catch {
          /* Ignore one unreadable journal and retry it on the next refresh. */
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(10, names.length) }, read));
    const current = rows
      .filter((row): row is SidebarSession => !!row)
      .sort((a, b) => b.modified.getTime() - a.modified.getTime());
    this.byFile = new Map(current.map((row) => [row.path, row]));
    this.byId.clear();
    for (const row of current) {
      const entries = this.byId.get(row.id) ?? [];
      entries.push(row);
      this.byId.set(row.id, entries);
    }
    this.directoryRevision = generation;
    return current;
  }
}
