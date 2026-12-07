import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { JsonRpcRequest } from "@earendil-works/pi-mcp";
import { authorizePlaywrightCall, replacePlaywrightFileLinks, stagePlaywrightFiles } from "./playwright-compat";

let workspace: string;
beforeEach(() => { workspace = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "playwright-policy-"))); });
afterEach(() => fs.rmSync(workspace, { recursive: true, force: true }));

function request(name: string, args: Record<string, unknown>): JsonRpcRequest {
  return { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } };
}

it("keeps ordinary browser output in the project and denies protected destinations", () => {
  expect(authorizePlaywrightCall(request("browser_take_screenshot", { filename: "screen.png" }), workspace))
    .toMatchObject({ params: { arguments: { filename: path.join(workspace, "screen.png") } } });
  expect(() => authorizePlaywrightCall(request("browser_take_screenshot", { filename: ".easymint/mcp.json" }), workspace))
    .toThrow("拒绝写入");
  expect(() => authorizePlaywrightCall(request("browser_evaluate", { filename: "../outside.json" }), workspace))
    .toThrow("拒绝写入");
});

it("authorizes upload paths as reads and passes only project files", () => {
  expect(authorizePlaywrightCall(request("browser_file_upload", { paths: ["test.png"] }), workspace))
    .toMatchObject({ params: { arguments: { paths: [path.join(workspace, "test.png")] } } });
  expect(() => authorizePlaywrightCall(request("browser_drop", { paths: ["../outside.txt"] }), workspace))
    .toThrow("拒绝读取");
});

it("separates browser filenames from project destinations", async () => {
  const privateDir = fs.mkdtempSync(path.join(os.tmpdir(), "playwright-private-"));
  try {
    const output = path.join(workspace, "screen.png");
    const screenshot = await stagePlaywrightFiles(request("browser_take_screenshot", { filename: output }), privateDir, async () => {});
    expect(screenshot.files?.output?.projectFile).toBe(output);
    expect(screenshot.files?.output?.privateFile).toContain(privateDir + path.sep);
    expect(screenshot.message).toMatchObject({ params: { arguments: { filename: screenshot.files?.output?.privateFile } } });
    const upload = path.join(workspace, "photo.png");
    const staged = await stagePlaywrightFiles(request("browser_file_upload", { paths: [upload] }), privateDir, async (source, copy) => {
      expect(source).toBe(upload);
      expect(copy).toContain(privateDir + path.sep);
      expect(path.basename(copy)).toBe("photo.png");
    });
    expect(staged.message).not.toMatchObject({ params: { arguments: { paths: [upload] } } });
    const files = staged.files!;
    const tempUpload = files.inputs[0]!.privateFile;
    expect(replacePlaywrightFileLinks({
      jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: JSON.stringify([tempUpload]) }] },
    }, files, workspace)).toMatchObject({ result: { content: [{ text: JSON.stringify([upload]) }] } });
  } finally {
    fs.rmSync(privateDir, { recursive: true, force: true });
  }
});
