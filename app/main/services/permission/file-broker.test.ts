import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { ExtensionToolContext } from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PermissionResult } from "./agent-permission-service";
import { captureFileDirectory, fileBrokerArgs } from "./file-broker";
import { createGuardedFileTool } from "./structured-file-tools";

let workspace: string;
beforeEach(() => { workspace = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "em-file-guard-"))); });
afterEach(() => { fs.rmSync(workspace, { recursive: true, force: true }); });

it("requires a complete, authorized transfer before replacing a file", () => {
  const file = path.join(workspace, "screenshot.txt");
  fs.writeFileSync(file, "original");
  const args = fileBrokerArgs(captureFileDirectory(workspace), file, { bytes: 3 });
  const incomplete = spawnSync(process.execPath, args, { cwd: workspace, input: "new", encoding: "utf8", timeout: 5000 });
  expect(incomplete.status, incomplete.stderr).toBe(1);
  expect(incomplete.stderr).toContain("文件传输未完成");
  expect(fs.readFileSync(file, "utf8")).toBe("original");
  expect(fs.readdirSync(workspace)).toEqual(["screenshot.txt"]);
});

it("checks the identity of the directory it was launched in", () => {
  const first = path.join(workspace, "first");
  const second = path.join(workspace, "second");
  fs.mkdirSync(first);
  fs.mkdirSync(second);
  const file = path.join(first, "out.txt");
  const args = fileBrokerArgs(captureFileDirectory(first), file, { bytes: 0 });
  const result = spawnSync(process.execPath, args, { cwd: second, input: Buffer.from([1]), encoding: "utf8", timeout: 5000 });
  expect(result.status, result.stderr).toBe(1);
  expect(result.stderr).toContain("文件所属目录已变化");
  expect(fs.readdirSync(second)).toEqual([]);
});

it("authorizes the path delivered by Pi before creating any directories", async () => {
  const { createWriteToolDefinition } = await import("@earendil-works/pi-coding-agent");
  const target = path.join(workspace, "new-folder", "file.txt");
  const deny = vi.fn(async () => ({ behavior: "deny" as const, message: "fixture write denied" }));
  const tool = createGuardedFileTool(createWriteToolDefinition, workspace, deny);
  const signal = new AbortController().signal;
  const context = { cwd: workspace } as ExtensionToolContext;
  await expect(tool.execute("fixture", { path: pathToFileURL(target).href, content: "fixture" }, signal, undefined, context)).rejects.toThrow("fixture write denied");
  expect(deny).toHaveBeenCalledWith("write", { path: target }, { signal, toolUseID: "fixture" });
  expect(fs.existsSync(path.dirname(target))).toBe(false);
});

it("keeps the original when the write permission changes before publication", async () => {
  const { createWriteToolDefinition } = await import("@earendil-works/pi-coding-agent");
  const file = path.join(workspace, "document.txt");
  fs.writeFileSync(file, "original");
  const authorize = vi.fn(async (): Promise<PermissionResult> => ({ behavior: "deny", message: "fixture permission revoked" }))
    .mockResolvedValueOnce({ behavior: "allow" });
  const tool = createGuardedFileTool(createWriteToolDefinition, workspace, authorize);
  const context = { cwd: workspace } as ExtensionToolContext;
  await expect(tool.execute("fixture", { path: file, content: "replacement" }, undefined, undefined, context))
    .rejects.toThrow("fixture permission revoked");
  expect(authorize).toHaveBeenCalledTimes(2);
  expect(fs.readFileSync(file, "utf8")).toBe("original");
  expect(fs.readdirSync(workspace)).toEqual(["document.txt"]);
});

it("publishes normal Pi writes and preserves another name of an existing file", async () => {
  const { createWriteToolDefinition, createEditToolDefinition } = await import("@earendil-works/pi-coding-agent");
  const allow = async () => ({ behavior: "allow" as const });
  const write = createGuardedFileTool(createWriteToolDefinition, workspace, allow);
  const edit = createGuardedFileTool(createEditToolDefinition, workspace, allow);
  const context = { cwd: workspace } as ExtensionToolContext;
  const target = path.join(workspace, "nested", "example.txt");
  const alias = path.join(workspace, "untouched.txt");
  await write.execute("initial", { path: target, content: "first" }, undefined, undefined, context);
  fs.linkSync(target, alias);
  await write.execute("overwrite", { path: target, content: "second" }, undefined, undefined, context);
  await edit.execute("edit", { path: target, edits: [{ oldText: "second", newText: "edited" }] }, undefined, undefined, context);
  expect(fs.readFileSync(target, "utf8")).toBe("edited");
  expect(fs.readFileSync(alias, "utf8")).toBe("first");
});
