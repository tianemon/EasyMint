import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { emHome, resolveHome } from "../utils/paths";
import { atomicWrite } from "./native-config-storage";
import { bindProjectDirectory } from "./project-directory";

const entry = z.object({
  id: z.uuid(),
  projectId: z.string(),
  projectPath: z.string(),
  directoryId: z.string(),
  title: z.string(),
  createdAt: z.number(),
});
export type ProjectSessionDraft = z.infer<typeof entry>;

function location(home: string) { return path.join(home, "project-session-drafts.json"); }

function read(home: string): ProjectSessionDraft[] {
  const file = location(home);
  return existsSync(file) ? z.array(entry).parse(JSON.parse(readFileSync(file, "utf8"))) : [];
}

/** Pi creates the journal when the first real message is written. */
export function registerProjectSessionDraft(draft: ProjectSessionDraft, home = emHome()): void {
  const rows = read(home);
  const previous = rows.find(row => row.id === draft.id);
  if (previous) {
    if (previous.projectId !== draft.projectId || previous.projectPath !== draft.projectPath ||
      previous.directoryId !== draft.directoryId) throw new Error("空会话标识已绑定到其他工作区。");
    return;
  }
  atomicWrite(location(home), JSON.stringify([...rows, draft]));
}

export function listProjectSessionDrafts(projectPath: string, home = emHome()): ProjectSessionDraft[] {
  const resolved = path.resolve(resolveHome(projectPath));
  const drafts = read(home).filter(row => row.projectPath === resolved);
  if (!drafts.length || !existsSync(resolved)) return [];
  const directory = bindProjectDirectory(resolved);
  return drafts.filter(row => row.directoryId === directory.directoryId);
}

export function findProjectSessionDraft(sessionId: string, projectPath: string, home = emHome()) {
  return listProjectSessionDrafts(projectPath, home).find(row => row.id === sessionId);
}

export function removeProjectSessionDraft(sessionId: string, projectPath: string, home = emHome()): boolean {
  if (!findProjectSessionDraft(sessionId, projectPath, home)) return false;
  atomicWrite(location(home), JSON.stringify(read(home).filter(row => row.id !== sessionId)));
  return true;
}
