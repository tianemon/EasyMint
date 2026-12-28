import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import { it, vi, expect } from "vitest";
import { closeProjectPlugins, projectPlugins } from "./host";
import { registerProjectPluginIpc } from "./ipc";
import { assetResponse } from "../chat-asset-stream";
import { packageRef } from "../../../shared/mibo-package";

const rpc = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, raw: unknown) => Promise<unknown>>(),
  mode: "standard",
}));
vi.mock("electron", () => ({
  app: { isPackaged: false },
  protocol: {},
  BrowserWindow: { getAllWindows: () => [] },
  ipcMain: { handle: (name: string, fn: never) => rpc.handlers.set(name, fn) },
}));
vi.mock("../window-manager", () => ({ getWindowProjectId: () => undefined }));
vi.mock("../session-cache", () => ({ readCache: () => ({ permissionMode: rpc.mode }) }));

it("binds page leases and card execution to the actual window, project, session and current access", async () => {
  const base = mkdtempSync(path.join(os.tmpdir(), "em-project-page-ipc-")),
    project = path.join(base, "app");
  mkdirSync(project);
  const store = { getDataDir: () => base, getProjects: () => [{ id: "local", path: project }] } as never;
  const sender = Object.assign(new EventEmitter(), { id: 90, isDestroyed: () => false });
  const invoke = (payload: object, root = project) =>
    rpc.handlers.get("project-plugins:request")!({ sender }, { project: root, payload });
  const sessionId = randomUUID();
  let opened = project;
  try {
    registerProjectPluginIpc(
      store,
      () => opened,
      async (_event, _root, id) => {
        if (id !== sessionId) throw Error("wrong session");
      },
    );
    const host = projectPlugins(store, project);
    await host.packages.ready;
    const pkg = host.packages.store.get("list-kit")!;
    const ref = packageRef(host.packages.store.edit(pkg.id, pkg.revision, { enabled: true }));
    const page = { action: "page", ref, command: "open" };
    await expect(invoke(page, base)).rejects.toThrow("项目已切换");
    const { url } = (await invoke(page)) as { url: string };
    const response = await assetResponse(new Request(url));
    expect(response.headers.get("content-security-policy")).toContain("sandbox allow-scripts");
    expect(await response.text()).toContain("mibo.plugin.page");
    const receipt = host.cards.render(sessionId, { root: { type: "text", text: "演示" }, fallback: "演示" });
    const card = { uiId: receipt.uiId, revision: receipt.revision, sessionId };
    await expect(invoke({ ...card, action: "card", sessionId: randomUUID() })).rejects.toThrow("wrong session");
    await expect(invoke({ ...card, action: "act", version: 0, button: "fake" })).rejects.toThrow("完全访问");
    rpc.mode = "full";
    await expect(invoke({ ...card, action: "act", version: 0, button: "fake" })).rejects.toThrow("未登记");
    sender.emit("did-navigate");
    expect((await assetResponse(new Request(url))).ok).toBe(false);
    const next = (await invoke(page)) as { url: string };
    opened = base;
    expect((await assetResponse(new Request(next.url))).status).toBe(403);
  } finally {
    sender.emit("destroyed");
    await closeProjectPlugins();
    rmSync(base, { recursive: true, force: true });
  }
});
