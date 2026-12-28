import fs from "node:fs";
import path from "node:path";
import { encode, NativeConfigStorage, readText } from "./native-config-storage";
import { bindProjectDirectory, sameProjectDirectory, type ProjectDirectory } from "./project-directory";
import { renameWorkspaceBinding } from "./project-workspaces";

/** Publish the new project path, local permissions and cleanup receipt together.
 * A concurrent skill toggle or folder revocation invalidates the original file. */
export async function commitProjectRename(
  home: string, id: string, from: ProjectDirectory, to: ProjectDirectory, name: string,
  cleanup: { oldDir: string; oldSessionDir: string; oldPiSessionDir?: string; timestamp: number },
) {
  if (!sameProjectDirectory(bindProjectDirectory(cleanup.oldDir), from) ||
      !sameProjectDirectory(bindProjectDirectory(to.cwd), to)) throw new Error("项目目录已变化");
  const originals = new Map<string, string | null>();
  const files = new Map<string, string>();
  function stage(file: string, edit: (text: string | null) => string | null) {
    const target = path.join(home, file);
    const text = readText(target);
    const next = edit(text);
    if (next !== null && text !== next) {
      originals.set(target, text);
      files.set(target, next);
    }
  }
  stage("project-workspaces.json", raw => raw === null ? null : renameWorkspaceBinding(raw, id, from, to));
  stage("em-settings.json", raw => {
    if (!raw) return raw;
    const data = JSON.parse(raw);
    const choices = data.skills?.choices;
    if (!choices) return raw;
    let changed = false;
    for (const [key, enabled] of Object.entries(choices)) {
      const prefix = /^(authored|imported):/.exec(key)?.[0];
      if (!prefix) continue;
      const source = key.slice(prefix.length);
      const relative = path.relative(cleanup.oldDir, source);
      if (!relative || relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative)) continue;
      choices[prefix + path.join(to.cwd, relative)] = enabled;
      delete choices[key];
      changed = true;
    }
    return changed ? encode(data) : raw;
  });
  stage("projects.json", raw => {
    const data = JSON.parse(raw ?? "{}");
    const project = data.projects.find((row: {id:string}) => row.id === id);
    if (!project || path.relative(project.path, cleanup.oldDir) ||
      data.projects.some((row: {path:string}) => !path.relative(row.path, to.cwd))) throw Error("项目登记已变化");
    Object.assign(project, { name, path: to.cwd, lastOpenedAt: new Date().toISOString() });
    return encode(data);
  });
  stage(".cleanup-pending.json", raw => {
    const pending = JSON.parse(raw ?? "[]");
    if (!Array.isArray(pending)) throw Error("原有清理记录无法读取，已保留原项目");
    const identities = [cleanup.oldDir, cleanup.oldSessionDir, cleanup.oldPiSessionDir]
      .filter((dir): dir is string => !!dir && fs.existsSync(dir)).map(dir => ({ dir, ...bindProjectDirectory(dir) }));
    return encode([...pending, { ...cleanup, identities }]);
  });
  await new NativeConfigStorage(home).commit(new Map(), "project-rename", originals, files);
}

/** v1.11 receipts have no identities. A new receipt never authorizes a
 * replacement that appeared at the old location after the app quit. */
export function canCleanRenamedDirectory(task: {identities?: Array<ProjectDirectory & {dir:string}>}, dir: string) {
  if (task.identities === undefined) return true;
  const expected = task.identities.find(item => item.dir === dir);
  return !!expected && sameProjectDirectory(expected, bindProjectDirectory(dir));
}
