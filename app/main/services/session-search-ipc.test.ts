import { EventEmitter } from "node:events";
import path from "node:path";
import type { IpcMainInvokeEvent } from "electron";
import { expect, it, vi } from "vitest";
import { createSessionSearchHandler } from "./session-search-ipc";
import { registerMiBoWorkspace } from "./mibo-workspace";

const active = new Map<number, string>();
const closed = vi.fn();
const lookup = vi.fn(async (root: string, query: string) => ({ root, query }));
vi.mock("electron", () => ({ BrowserWindow: { fromWebContents: (owner: unknown) => owner } }));
vi.mock("./window-manager", () => ({ getWindowProjectId: (id: number) => active.get(id) }));
vi.mock("./session-search", () => ({
  SessionSearch: class {
    constructor(readonly root: string) {}
    close() {
      closed(this.root);
    }
    search(query: string) {
      return lookup(this.root, query);
    }
  },
}));
const base = path.resolve("test-projects");
const store = {
  getProjects: () => ["a", "b"].map((id) => ({ id, path: path.join(base, id) })),
  getSettings: () => ({ defaultProjectDir: base }),
} as unknown as Parameters<typeof createSessionSearchHandler>[0];
const invoke = createSessionSearchHandler(store, () => false);
function workspace(id: number, projectId?: string) {
  const sender = Object.assign(new EventEmitter(), { id, isDestroyed: () => false, mainFrame: {} });
  if (projectId) active.set(id, projectId);
  const event = { sender, senderFrame: sender.mainFrame } as unknown as IpcMainInvokeEvent;
  registerMiBoWorkspace(event.sender);
  return event;
}

it("uses only the invoking window, including the unbound workspace, and excludes nested frames", async () => {
  const a = workspace(11, "a"),
    b = workspace(12, "b"),
    empty = workspace(13);
  await expect(invoke(a, { projectId: "b", query: "菜单" })).rejects.toThrow(/项目/);
  await expect(invoke(a, { projectId: "a", projectPath: path.join(base, "b"), query: "菜单" })).rejects.toThrow(/参数/);
  await expect(invoke({ ...b, senderFrame: null }, { projectId: "b", query: "菜单" })).rejects.toThrow(/项目窗口/);
  const [left, right, other] = await Promise.all([
    invoke(a, { projectId: "a", query: "菜单" }),
    invoke(b, { projectId: "b", query: "菜单" }),
    invoke(empty, { projectId: "", query: "菜单" }),
  ]);
  expect(left).toMatchObject({ root: path.join(base, "a") });
  expect(right).toMatchObject({ root: path.join(base, "b") });
  expect(other).toMatchObject({ root: path.join(base, "workspace") });
  closed.mockClear();
  await invoke(a, { projectId: "a", query: "" });
  expect(closed).toHaveBeenCalledExactlyOnceWith(path.join(base, "a"));
  b.sender.emit("destroyed");
  expect(closed).toHaveBeenLastCalledWith(path.join(base, "b"));
});

it("drops results after a project switch and ignores a late close from the old project", async () => {
  const event = workspace(15, "a");
  const reading = invoke(event, { projectId: "a", query: "菜单" });
  active.set(15, "b");
  await expect(reading).rejects.toThrow(/项目/);
  await invoke(event, { projectId: "b", query: "菜单" });
  closed.mockClear();
  await invoke(event, { projectId: "a", query: "" });
  expect(closed).not.toHaveBeenCalled();
  event.sender.emit("did-navigate");
  expect(closed).toHaveBeenCalledExactlyOnceWith(path.join(base, "b"));
  expect(event.sender.listenerCount("destroyed")).toBe(0);
});

it("resets the search cache expiry on reopen and drops it on idle", async () => {
  vi.useFakeTimers();
  const event = workspace(16, "a");
  const query = (text: string) => invoke(event, { projectId: "a", query: text });
  try {
    closed.mockClear();
    await query("正文");
    await query("");
    expect(closed).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(50_000);
    await query("新关键词");
    vi.advanceTimersByTime(10_000);
    expect(closed).toHaveBeenCalledTimes(1);
    await query("");
    vi.advanceTimersByTime(60_000);
    expect(closed).toHaveBeenCalledTimes(3);
    expect(event.sender.listenerCount("destroyed")).toBe(0);
    expect(event.sender.listenerCount("did-navigate")).toBe(0);
  } finally {
    event.sender.emit("destroyed");
    vi.useRealTimers();
  }
});
