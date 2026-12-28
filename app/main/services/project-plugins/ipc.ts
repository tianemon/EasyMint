import { createHash } from "node:crypto";
import p from "node:path";
import { BrowserWindow, ipcMain } from "electron";
import { z } from "zod";
import { expectPayload, pathString } from "../../ipc-validation";
import { resolveHome } from "../../utils/paths";
import { getWindowProjectId } from "../window-manager";
import { readCache } from "../session-cache";
import { leasePluginPage, releaseAsset } from "../chat-asset-stream";
import type { Store } from "../store";
import { onProjectPluginsChanged, projectPlugins } from "./host";

type Invoke = Electron.IpcMainInvokeEvent;
const windows = new WeakMap<Electron.WebContents, AbortController>();

// A page can be the very first user of the asset protocol in this window.
// Retire its leases and pending work even if no other chat attachment was opened.
function windowSignal(sender: Electron.WebContents) {
  let controller = windows.get(sender);
  if (controller) return controller.signal;
  controller = new AbortController();
  const owner = sender.id;
  const release = () => {
    windows.get(sender)?.abort();
    windows.delete(sender);
    releaseAsset(owner);
    sender.removeListener("destroyed", release);
    sender.removeListener("did-navigate", release);
    sender.removeListener("render-process-gone", release);
  };
  sender.once("destroyed", release);
  sender.once("did-navigate", release);
  sender.once("render-process-gone", release);
  windows.set(sender, controller);
  return controller.signal;
}

export function registerProjectPluginIpc(
  store: Store,
  openedProjectRoot: (event: Invoke) => string,
  changeSession: (event: Invoke, project: string, sessionId: string) => Promise<void>,
) {
  onProjectPluginsChanged((project, uiId) => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (win.isDestroyed() || win.webContents.isDestroyed()) continue;
      const id = getWindowProjectId(win.id);
      const opened =
        id && store.getProjects().find((item) => item.id === id && p.resolve(resolveHome(item.path)) === project);
      if (opened) win.webContents.send("project-plugins:changed", opened.path, uiId);
    }
  });
  ipcMain.handle("project-plugins:request", async (event, raw: unknown) => {
    const { project, payload } = expectPayload(
      z.object({ project: pathString, payload: z.record(z.string(), z.unknown()) }),
      raw,
    );
    const check = () => {
      if (!project || event.sender.isDestroyed() || openedProjectRoot(event) !== project)
        throw Error("项目已切换");
    };
    check();
    const signal = windowSignal(event.sender);
    const { sessionId, ...request } = payload;
    const id = z.string().min(1).optional().parse(sessionId);
    if (id && request.action !== "directory") await changeSession(event, project, id);
    check();
    const host = projectPlugins(store, project);
    const manage = () => {
      check();
      if (request.action === "act" && (!id || readCache(id)?.permissionMode !== "full"))
        throw Error("此操作需要当前项目会话的完全访问权限");
    };
    if (request.action === "release") {
      const url = z.string().startsWith("em-asset://project-plugin/").parse(request.url);
      releaseAsset(event.sender.id, url);
      return true;
    }
    const result = await host.request(request, { check, manage, signal }, id);
    if (request.action === "page") {
      const { html, digest } = z.object({ html: z.string(), digest: z.string() }).parse(result);
      const ref = z
        .object({ id: z.string(), installId: z.string(), digest: z.string(), revision: z.number() })
        .parse(request.ref);
      const valid = () => {
        try {
          signal.throwIfAborted();
          check();
          host.check();
          host.packages.store.require(ref);
          return true;
        } catch {
          return false;
        }
      };
      if (!valid() || createHash("sha256").update(html).digest("hex") !== digest) throw Error("插件页面已变化");
      return { url: leasePluginPage(html, { owner: event.sender.id, valid }) };
    }
    check();
    return result;
  });
}
