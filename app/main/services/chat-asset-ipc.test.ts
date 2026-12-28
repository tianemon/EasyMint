import { setWorkspaceLookup } from "./workspace-paths";
import { EventEmitter } from "node:events";
import { registerWorkspaceLinks } from "./workspace-links";
import { closeAssetPreviews } from "./asset-preview-service";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, realpath, rm, writeFile, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Store } from "./store";

const fixture = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => Promise<unknown>>(),
  choose: vi.fn(),
  save: vi.fn(),
  open: vi.fn(),
  frame: {},
}));
vi.mock("electron", () => ({
  BrowserWindow: { fromWebContents: () => ({ id: 1, isDestroyed: () => false }) },
  dialog: { showOpenDialog: fixture.choose, showSaveDialog: fixture.save },
  shell: { openPath: fixture.open },
  clipboard: {},
  ipcMain: { handle: (name: string, handler: (...args: unknown[]) => Promise<unknown>) => fixture.handlers.set(name, handler) },
}));
vi.mock("./window-manager", () => ({ getWindowProjectId: () => "project" }));
vi.mock("./reply-pages", () => ({}));
vi.mock("./chat-asset-catalog", () => ({}));
vi.mock("./ipc-broadcast", () => ({}));
vi.mock("./ui-language", () => ({ t: (key: string) => key }));
vi.mock("./chat-asset-stream", () => ({ leaseAsset: () => "em-asset://fixture", releaseAsset: vi.fn() }));

let dir: string;
let root: string;
let outside: string;
const event = {senderFrame: fixture.frame, sender: {id: 5, mainFrame: fixture.frame, once: vi.fn(), isDestroyed: () => false}};
const call = (name: string, ...args: unknown[]) => fixture.handlers.get(name)!(event, root, ...args);

beforeEach(async () => {
  dir = await realpath(await mkdtemp(path.join(os.tmpdir(), "em-asset-preview-")));
  vi.stubEnv("EASYMINT_HOME", path.join(dir, "state"));
  root = path.join(dir, "project");
  outside = path.join(dir, "outside.md");
  await mkdir(root);
  await writeFile(outside, "# File outside the project");
  const { registerChatAssetIpc } = await import("./chat-asset-ipc");
  registerChatAssetIpc({getProjects: () => [{id: "project", path: root}]} as unknown as Store);
  fixture.choose.mockReset().mockResolvedValue({canceled: true, filePaths: []});
  fixture.open.mockReset();
});
afterEach(async () => {
  await closeAssetPreviews();
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

it("opens the first deliberate sidebar preview without selection or granting future background reads", async () => {
  await expect(call("assets:preview", {path: outside}, true)).resolves.toMatchObject({path: outside, url: "em-asset://fixture"});
  expect(fixture.choose).not.toHaveBeenCalled();
  await expect(call("assets:preview", {path: outside}, false)).rejects.toThrow("Select the file");
  await expect(call("assets:reference-path", {path: outside})).rejects.toThrow("Select the file");
  await call("assets:act", {path: outside}, "open");
  expect(fixture.choose).toHaveBeenCalledOnce();
  expect(fixture.open).not.toHaveBeenCalled();
});

it("does not allow the sidebar preview to open protected configuration files", async () => {
  const state = path.join(dir, "state");
  const protectedFile = path.join(state, "em-settings.json");
  await mkdir(state);
  await writeFile(protectedFile, "{}");
  await expect(call("assets:preview", {path: protectedFile}, true)).rejects.toThrow("File is unavailable");
  expect(fixture.choose).not.toHaveBeenCalled();
});

it("previews and saves full managed paste text only from workspace frames", async () => {
  const { pastedTextStore } = await import("./pasted-text");
  const { registerMiBoWorkspace } = await import("./mibo-workspace");
  const text = "第一行\r\n" + "中文🌱".repeat(7500) + "\n末尾";
  const file = await pastedTextStore().save(text);
  const invoke = fixture.handlers.get("file:pastedText")!;
  const sender = {...event.sender};
  const workspace = {...event,sender};
  await expect(invoke(workspace,file.path,"read")).rejects.toThrow();
  registerMiBoWorkspace(sender as unknown as Electron.WebContents);
  await expect(invoke({...workspace,senderFrame:{}},file.path,"read")).rejects.toThrow();
  await expect(invoke(workspace,path.join(root,path.basename(file.path)),"read")).rejects.toThrow();
  await expect(invoke(workspace,file.path,"read")).resolves.toBe(text);
  fixture.save.mockResolvedValueOnce({canceled:true});
  await expect(invoke(workspace,file.path,"save")).resolves.toBe(false);
  const dest = path.join(root,"副本.txt");
  fixture.save.mockResolvedValueOnce({canceled:false,filePath:dest});
  await expect(invoke(workspace,file.path,"save")).resolves.toBe(true);
  expect(await readFile(dest,"utf8")).toBe(text);
  expect(await readFile(file.path,"utf8")).toBe(text);
});

it.each([["原型 #1.html", "text/html"], ["logo.svg", "image/svg+xml"], ["photo.png", "image/png"], ["notes.txt", "text/plain"], ["book.pdf", "application/pdf"]])("routes Open for %s to the source window, never shell", async (name, mime) => {
  const file = path.join(root, name);
  await writeFile(file, "selected file");
  const tab = new EventEmitter();
  const open = vi.fn((_url: string, _internal: boolean) => tab as Electron.WebContents);
  registerWorkspaceLinks(event.sender as unknown as Electron.WebContents, open);
  try {
    await call("assets:act", {path:file}, "open");
    expect(fixture.open).not.toHaveBeenCalled();
    expect(open).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/^http:\/\/127\.0\.0\.1:/), true);
    const response = await fetch(open.mock.calls[0]![0]);
    expect(response.headers.get("content-type")).toContain(mime);
    expect(await response.text()).toBe("selected file");
  } finally { tab.emit("destroyed"); }
});

it("references an additional workspace only while the project has the grant", async () => {
  const cwd = path.join(dir, "mobile");
  await mkdir(cwd);
  const file = path.join(cwd, "sample.md");
  await writeFile(file, "shared");
  try {
    setWorkspaceLookup(() => [{ id: "mobile", cwd }]);
    await expect(call("assets:reference-path", {path: file})).resolves.toBe(file);
  } finally { setWorkspaceLookup(() => []); }
  await expect(call("assets:reference-path", {path: file})).rejects.toThrow("Select the file");
});
