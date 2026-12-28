import { resolveHome } from "../utils/paths";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import type { WorkspaceFolder } from "../../shared/project-workspaces";
import { atomicWrite, lockConfigDirectory } from "./native-config-storage";
import { bindProjectDirectory, sameProjectDirectory, type ProjectDirectory } from "./project-directory";
import { isWithin, pathHitsAny, protectedTargetsForMode } from "./permission/access-policy";

const binding = z.object({ cwd: z.string(), directoryId: z.string() });
const catalog = z.array(binding.extend({
  projectId: z.string(),
  folders: z.array(binding.extend({ id: z.string() })),
}));
type Entry = z.infer<typeof catalog>[number];
type Project = { id: string; path: string };

function current(binding: ProjectDirectory) {
  try { return sameProjectDirectory(binding, bindProjectDirectory(binding.cwd)); }
  catch { return false; }
}

/** Only the app's own verified copy-and-rename can carry grants to a new
 * directory identity. Reopening an unrelated replacement must never do so. */
export function renameWorkspaceBinding(raw: string, projectId: string, from: ProjectDirectory, to: ProjectDirectory) {
  const entries = catalog.parse(JSON.parse(raw));
  const entry = entries.find(item => item.projectId === projectId && sameProjectDirectory(item, from));
  if (!entry) return raw;
  Object.assign(entry, to);
  return JSON.stringify(entries, null, 2);
}

// Keep local grants separate from importable project settings and project files.
export class ProjectWorkspaces {
  private readonly file: string;
  private entries: Entry[] = [];
  private revision?: string;
  constructor(private dir: string, private projects: () => Project[]) {
    this.file = path.join(dir, "project-workspaces.json");
  }

  private read() {
    return fs.existsSync(this.file) ? catalog.parse(JSON.parse(fs.readFileSync(this.file, "utf8"))) : [];
  }

  // Multiple desktop processes can share the same config directory. A revoked
  // grant must disappear on the next operation even in an already open process.
  private live() {
    try {
      const stat = fs.statSync(this.file, { bigint: true, throwIfNoEntry: false });
      const revision = stat && [stat.dev, stat.ino, stat.ctimeNs, stat.size].join(":");
      if (revision !== this.revision) {
        this.entries = stat ? this.read() : [];
        this.revision = revision;
      }
      return this.entries;
    } catch {
      this.revision = undefined;
      this.entries = [];
      throw new Error("工作目录配置不可用");
    }
  }

  grants(cwd: string) {
    try {
      const entries = this.live();
      if (!entries.length) return [];
      const main = bindProjectDirectory(cwd);
      const candidates = entries.filter(item => sameProjectDirectory(item, main));
      if (!candidates.length) return [];
      const projects = this.projects();
      const entry = candidates.find(item => projects.some(project => project.id === item.projectId &&
        sameProjectDirectory(main, bindProjectDirectory(project.path))));
      return entry?.folders.filter(current) ?? [];
    } catch { return []; }
  }

  paths(cwd: string) { return this.grants(cwd).map(folder => folder.cwd); }

  list(project: Project): WorkspaceFolder[] {
    const main = bindProjectDirectory(project.path);
    const entry = this.live().find(item => item.projectId === project.id && sameProjectDirectory(item, main));
    return entry?.folders.map(folder => ({ id: folder.id, path: folder.cwd, available: current(folder) })) ?? [];
  }

  fileScope(project: Project | undefined, target: string) {
    if (!project || !target) return;
    const file = path.resolve(resolveHome(target));
    const root = path.resolve(resolveHome(project.path));
    if (isWithin(root, file)) return { root, projectId: project.id, grantId: undefined };
    const grant = this.list(project).find(item => item.available && isWithin(item.path, file));
    if (grant) return { root: grant.path, projectId: project.id, grantId: grant.id };
  }

  change(project: Project, expected: ProjectDirectory, action: { add: string[] } | { remove: string }) {
    const release = lockConfigDirectory(this.dir);
    try {
      const main = bindProjectDirectory(project.path);
      if (!sameProjectDirectory(main, expected)) throw new Error("Project changed");
      const entries = this.read();
      const existing = entries.find(item => item.projectId === project.id && sameProjectDirectory(main, item));
      const folders = [...(existing?.folders ?? [])];
      if ("remove" in action) {
        const index = folders.findIndex(folder => folder.id === action.remove);
        if (index < 0) throw new Error("Unknown folder");
        folders.splice(index, 1);
      } else {
        const denied = [...protectedTargetsForMode("standard", main.cwd), this.dir];
        for (const selected of action.add) {
          const folder = bindProjectDirectory(selected);
          const root = folder.cwd;
          if (isWithin(root, os.homedir()) || isWithin(root, this.dir) || path.parse(root).root === root ||
              pathHitsAny(root, denied, main.cwd) ||
              [main, ...folders].some(other => other.directoryId === folder.directoryId ||
                isWithin(root, other.cwd) || isWithin(other.cwd, root))) return false;
          folders.push({ ...folder, id: randomUUID() });
        }
      }
      const next = entries.filter(item => item.projectId !== project.id);
      if (folders.length) next.push({ ...main, projectId: project.id, folders });
      atomicWrite(this.file, JSON.stringify(next, null, 2));
      this.revision = undefined;
      this.entries = [];
      return true;
    } finally { release(); }
  }
}
