import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { readMintRules, previewMintReference, saveMintRules } from "./mint-rules";
import { loadProjectRuleFiles, projectRuleRevision } from "./project-rule-files";
import { protectedPersistencePaths } from "./permission/access-policy";

vi.mock("electron", () => ({ app: { isPackaged: false, getPath: () => os.tmpdir() } }));
let home: string, agent: string, project: string, target: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "em-mint-rules-"));
  vi.spyOn(os, "homedir").mockReturnValue(home);
  vi.stubEnv("EASYMINT_HOME", path.join(home, "mint"));
  agent = path.join(home, "mint", "agent");
  target = path.join(agent, "AGENTS.md");
  project = path.join(home, "project");
  fs.mkdirSync(project);
});
afterEach(() => {
  vi.unstubAllEnvs(); vi.restoreAllMocks();
  fs.rmSync(home, { recursive: true, force: true });
});

it("reads only the explicitly requested local reference, never creates or imports rules on preview", () => {
  expect(readMintRules()).toMatchObject({ path: target, revision: null, content: "" });
  expect(previewMintReference("claude")).toBeNull();
  for (const [dir, name] of [[".claude", "CLAUDE.md"], [".codex", "AGENTS.md"]]) {
    fs.mkdirSync(path.join(home, dir));
    fs.writeFileSync(path.join(home, dir, name), dir);
  }
  expect(previewMintReference("codex")?.content).toBe(".codex");
  expect(previewMintReference("claude")?.content).toBe(".claude");
  expect(() => previewMintReference("../unrelated" as "codex")).toThrow();
  expect(loadProjectRuleFiles(project, agent)).toEqual([]);
  expect(fs.existsSync(agent)).toBe(false);
  const before = projectRuleRevision(project, agent);
  const saved = saveMintRules("Mint only", null);
  expect(saved.revision).toBeTruthy();
  expect(projectRuleRevision(project, agent)).toBeGreaterThan(before);
  expect(loadProjectRuleFiles(project, agent).map(file => file.content)).toEqual(["Mint only"]);
  expect(() => previewMintReference("claude")).toThrow();
  expect(() => saveMintRules("overwrite", null)).toThrow();
  expect(fs.readFileSync(path.join(home, ".claude", "CLAUDE.md"), "utf8")).toBe(".claude");
  expect(fs.readFileSync(path.join(home, ".codex", "AGENTS.md"), "utf8")).toBe(".codex");
  expect(protectedPersistencePaths(project)).toContain(target);
});

it("keeps intentionally blank files, detects overrides and refuses stale editor saves", () => {
  const saved = saveMintRules("first", null);
  const blank = saveMintRules(" \n", saved.revision);
  expect(blank.revision).not.toBeNull();
  expect(previewMintReference("codex")).toBeNull();
  expect(fs.readFileSync(target, "utf8")).toBe(" \n");
  const override = path.join(agent, "AGENTS.override.md");
  fs.writeFileSync(override, "override");
  expect(readMintRules().overridePath).toBe(override);
  fs.writeFileSync(target, "external edit");
  expect(() => saveMintRules("draft", blank.revision)).toThrow();
  expect(fs.readFileSync(target, "utf8")).toBe("external edit");
  expect(fs.readFileSync(override, "utf8")).toBe("override");
});

it("refuses links, invalid UTF-8 and oversized files instead of clobbering them", () => {
  fs.mkdirSync(agent, {recursive: true});
  const unrelated = path.join(project, "unrelated");
  fs.writeFileSync(unrelated, "untouched");
  fs.symlinkSync(unrelated, target);
  expect(() => readMintRules()).toThrow();
  expect(() => saveMintRules("init", null)).toThrow();
  fs.unlinkSync(target);
  fs.writeFileSync(target, Buffer.from([0xff]));
  expect(() => readMintRules()).toThrow();
  fs.writeFileSync(target, Buffer.alloc(1024 * 1024 + 1));
  expect(() => readMintRules()).toThrow();
  fs.unlinkSync(target);
  fs.symlinkSync(project, path.join(home, ".codex"), "dir");
  expect(() => previewMintReference("codex")).toThrow();
  expect(fs.readFileSync(unrelated, "utf8")).toBe("untouched");
});

it.each([[".codex", "AGENTS.md"], [".claude", "CLAUDE.md"]])("does not load %s global rules from a nested worktree or a project symlink", (dir, name) => {
  const nested = path.join(home, dir, "worktrees", "repo");
  fs.mkdirSync(nested, { recursive: true });
  const reference = path.join(home, dir, name);
  fs.writeFileSync(reference, "REFERENCE_ONLY");
  fs.writeFileSync(path.join(nested, "AGENTS.md"), "LOCAL");
  expect(loadProjectRuleFiles(nested, agent).map(file => file.content)).toEqual(["LOCAL"]);
  fs.symlinkSync(reference, path.join(project, "AGENTS.md"));
  const warn = vi.fn();
  expect(loadProjectRuleFiles(project, agent, warn)).toEqual([]);
  expect(warn).toHaveBeenCalledWith(expect.stringContaining("EACCES"));
});
