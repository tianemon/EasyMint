// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ProjectDirectoryPage, ProjectDirectoryRequest } from "@shared/project-files";
import { FileTreePanel } from "./FileTreePanel";

type Reply = ProjectDirectoryPage;
let container: HTMLDivElement, root: Root;
let pending: Array<{ directory: string; request: ProjectDirectoryRequest; resolve: (value: Reply) => void; reject: (error: Error) => void }>;
const readTree = vi.fn();
const releaseTreeCursor = vi.fn(async () => {});
const onReferenceFile = vi.fn();
const onOpenFile = vi.fn();
const node = (name: string, directory = "/fixture", isDirectory = false): FileNode => ({
  name, path: directory + "/" + name, isDirectory,
});
const reply = (name: string): Reply => ({ nodes: [node(name)] });
const render = (active = true, projectPath = "/fixture") => act(async () =>
  root.render(createElement(FileTreePanel, { projectPath, active, onReferenceFile, onOpenFile })),
);
const reopen = async () => { await render(false); await render(true); };
const button = (label: string) => [...container.querySelectorAll("button")].find((item) => item.textContent === label)!;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  pending = [];
  readTree.mockReset().mockImplementation((directory: string, request: ProjectDirectoryRequest) =>
    new Promise<Reply>((resolve, reject) => pending.push({ directory, request, resolve, reject })),
  );
  onReferenceFile.mockClear();
  onOpenFile.mockClear();
  releaseTreeCursor.mockClear();
  Object.assign(window, { electronAPI: { file: { readTree, releaseTreeCursor } } });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("reads only the root on entry and keeps expanded paths when refreshing the visible tree", async () => {
  await render(false);
  expect(readTree).not.toHaveBeenCalled();
  await render();
  const folder = node("docs", "/fixture", true);
  await act(async () => pending[0]!.resolve({ nodes: [folder] }));
  expect(pending.map((request) => request.directory)).toEqual(["/fixture"]);
  await act(async () => button("docs").click());
  expect(pending[1]?.directory).toBe(folder.path);
  await act(async () => pending[1]!.resolve({ nodes: [node("note.md", folder.path)] }));
  expect(container.textContent).toContain("note.md");
  await reopen();
  expect(pending.slice(2).map((request) => request.directory)).toEqual(["/fixture", folder.path]);
  expect(container.textContent).toContain("note.md");
});

it("retains cached rows while refreshing and ignores stale successes", async () => {
  await render();
  await act(async () => pending[0]!.resolve(reply("cached.txt")));
  await reopen();
  expect(container.textContent).toContain("cached.txt");
  await reopen();
  await act(async () => pending[2]!.resolve(reply("new.txt")));
  await act(async () => pending[1]!.resolve(reply("old.txt")));
  expect(container.textContent).toBe("new.txt");
});

it("ignores a stale rejection but displays the latest error and supports retry", async () => {
  await render();
  await reopen();
  await act(async () => pending[1]!.resolve(reply("new.txt")));
  await act(async () => pending[0]!.reject(new Error("stale failure")));
  expect(container.textContent).toBe("new.txt");
  await reopen();
  await act(async () => pending[2]!.reject(new Error("latest failure")));
  expect(container.textContent).toContain("latest failure");
  await act(async () => button("重试").click());
  await act(async () => pending[3]!.resolve(reply("recovered.txt")));
  expect(container.textContent).toBe("recovered.txt");
});

it("clears the previous project's rows and ignores its response after switching projects", async () => {
  await render();
  await act(async () => pending[0]!.resolve(reply("project-a.txt")));
  await reopen();
  await render(true, "/other-project");
  expect(container.textContent).not.toContain("project-a.txt");
  await act(async () => pending[2]!.resolve({ nodes: [node("project-b.txt", "/other-project")] }));
  await act(async () => pending[1]!.resolve(reply("late-a.txt")));
  expect(container.textContent).toBe("project-b.txt");
});

it("opens a clicked file and keeps path copying and references in the context menu", async () => {
  const copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
  const file = node("main.ts");
  await render();
  await act(async () => pending[0]!.resolve({ nodes: [file] }));
  await act(async () => button(file.name).click());
  expect(onOpenFile).toHaveBeenCalledExactlyOnceWith(file);
  expect(onReferenceFile).not.toHaveBeenCalled();

  const openMenu = () => act(async () => {
    button(file.name).dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 16, clientY: 24 }));
  });
  await openMenu();
  await act(async () => button("复制完整路径").click());
  expect(copy).toHaveBeenCalledExactlyOnceWith(file.path);
  await openMenu();
  await act(async () => button("引用到聊天").click());
  expect(onReferenceFile).toHaveBeenCalledExactlyOnceWith(file);
});

it("appends pages and keeps the loaded rows and cursor when the directory revision is unchanged", async () => {
  const bookmark = { revision: "unchanged", count: 2, digest: "1".repeat(64) };
  await render();
  await act(async () => pending[0]!.resolve({ ...reply("first.txt"), revision: "unchanged", cursor: "first-page" }));
  await act(async () => button("加载更多文件").click());
  expect(pending[1]?.request).toEqual({ cursor: "first-page" });
  await act(async () => pending[1]!.resolve({ ...reply("second.txt"), revision: "unchanged", cursor: "second-page", bookmark }));
  await reopen();
  expect(pending[2]?.request).toEqual({ revision: "unchanged" });
  await act(async () => pending[2]!.resolve({ nodes: [], unchanged: true }));
  expect(container.textContent).toContain("first.txtsecond.txt");
  await act(async () => button("加载更多文件").click());
  expect(pending[3]?.request).toEqual({ cursor: "second-page", bookmark });
  await act(async () => pending[3]!.resolve({ ...reply("third.txt"), revision: "unchanged", cursor: "third-page" }));
  expect(container.textContent).toContain("first.txtsecond.txtthird.txt");
  await render(true, "/other-project");
  expect(releaseTreeCursor).toHaveBeenCalledExactlyOnceWith("third-page");
});
