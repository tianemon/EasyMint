import path from "node:path";

export function sessionSubagentsDirectory(sessionFile: string): string {
  return path.join(path.dirname(sessionFile), path.basename(sessionFile, ".jsonl"), "subagents");
}

export function projectSubagentDirectories(sessionDir: string, parentId: string, parentFile?: string): string[] {
  const legacy = path.join(sessionDir, parentId, "subagents");
  const standard = parentFile ? sessionSubagentsDirectory(parentFile) : legacy;
  return standard === legacy ? [legacy] : [standard, legacy];
}
