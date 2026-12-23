import { existsSync, rmSync } from "node:fs";
import path from "node:path";

/** Remove only the matching legacy progress file when its session is deleted. */
export function deleteSessionTodos(projectPath: string, sessionId: string): void {
  if (!/^[A-Za-z0-9_-]+$/.test(sessionId)) return;
  const file = path.join(projectPath, ".easymint", "session-todos", `${sessionId}.json`);
  if (existsSync(file)) rmSync(file, {force:true});
}
