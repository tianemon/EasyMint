import { expect, it } from "vitest";
import { buildWorkspaceReference } from "./workspace-reference";

it("retains the project’s existing development record and current machine context", () => {
  const sections = buildWorkspaceReference({
    projectName: "Fixture", machine: "Apple M2",
    developLog: "# 开发记录\n\n## 当前进度快照\n\n**2026-11-20 已跨会话验证**：保存通过。\n",
    evidence: { hasContent: true, signal: "fixture", git: { head: "abc123", commits: 42, dirty: 0, lastCommitAt: 0, recent: [] } },
  });
  expect(sections[0]).toContain("Fixture · 开发记录（截至 2026-11-20）");
  expect(sections[0]).not.toContain("abc123");
  expect(sections[1]).toContain("Apple M2");
});

it("keeps recent chat only as the last resort when a project has no development or repository evidence", () => {
  expect(buildWorkspaceReference({ session: { turns: 2, lastUser: "你好" } })).toEqual([]);
  expect(buildWorkspaceReference({ session: { turns: 2, lastUser: "把记忆保存为 Markdown", lastAssistant: "已保存" } })[0]).toContain("最近会话");
});
