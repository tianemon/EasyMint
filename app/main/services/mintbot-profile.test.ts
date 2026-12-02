import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { mintBotProfileStore } from "./mintbot-profile";

let directory: string;
beforeEach(() => { directory = mkdtempSync(path.join(os.tmpdir(), "mibo-profile-")); });
afterEach(() => { rmSync(directory, { recursive: true, force: true }); });

it("resolves factory defaults without writing and keeps a legacy nickname while retiring its uploaded avatar", () => {
  const file = path.join(directory, "profile.json");
  const store = mintBotProfileStore(directory);
  expect(store.profile()).toMatchObject({ name: "MiBo", style: "maid" });
  expect(store.role()).toMatchObject({ personality: expect.stringContaining("像伙伴一样接话"), rules: "" });
  expect(existsSync(file)).toBe(false);
  writeFileSync(file, JSON.stringify({ name: "MintBot", avatar: "custom.png", chatThinking: "medium" }));
  expect(store.profile()).toMatchObject({ name: "MintBot", style: "maid", chatThinking: "medium" });
  expect(store.profile()).not.toHaveProperty("avatar");
});

it("merges appearance changes with independently edited role fields and restores only the role", () => {
  const editor = mintBotProfileStore(directory), other = mintBotProfileStore(directory);
  const initial = editor.role();
  const custom = { personality: "第一行\n第二行", rules: "保留原始链接" };
  other.updateProfile({ style: "teacher", name: "阿米" });
  const saved = editor.saveRole({ role: custom, revision: initial.revision });
  other.updateProfile({ chatThinking: "high" });
  expect(other.role()).toEqual(saved);
  expect(editor.replyPrompt("基础职责")).toContain("## 人格\n第一行\n第二行\n\n## 用户规则\n保留原始链接");
  expect(() => other.saveRole({ role: null, revision: initial.revision })).toThrow("已更新");
  expect(editor.saveRole({ role: null, revision: saved.revision })).toEqual(initial);
  expect(other.profile()).toMatchObject({ style: "teacher", name: "阿米", chatThinking: "high" });
  expect(JSON.parse(readFileSync(path.join(directory, "profile.json"), "utf8"))).not.toHaveProperty("role");
});
