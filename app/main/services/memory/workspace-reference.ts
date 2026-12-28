import { latestRecordDate, parseDevelopLog, renderProjectSection } from "./develop-log";
import { describeEvidence, type ProjectEvidence } from "./project-evidence";
import { renderSessionFallback, worthRemembering, type SessionDigest } from "./session-digest";

export interface WorkspaceInput {
  projectName?: string;
  gitLastCommitDate?: string;
  developLog?: string | null;
  evidence?: ProjectEvidence;
  session?: SessionDigest;
  machine?: string;
  toolHint?: string;
  recentProjects?: string;
}

export function buildWorkspaceReference(input: WorkspaceInput): string[] {
  const name = input.projectName || "当前项目";
  const log = parseDevelopLog(input.developLog ?? "");
  const progress = renderProjectSection(log, { gitLastCommitDate: input.gitLastCommitDate });
  const parts: string[] = [];
  if (progress) {
    parts.push("## " + name + " · 开发记录（截至 " + (latestRecordDate(log) ?? "未知") + "）\n\n" + progress);
  } else if (input.evidence?.hasContent) {
    parts.push("## " + name + " · 仓库现状\n\n" + describeEvidence(input.evidence));
  } else if (input.session && worthRemembering(input.session)) {
    parts.push("## " + name + " · 最近会话\n\n" + renderSessionFallback(input.session));
  }
  if (input.machine) parts.push("## 本机\n\n" + input.machine);
  if (input.recentProjects) parts.push(input.recentProjects);
  if (input.toolHint) parts.push(input.toolHint);
  return parts;
}
