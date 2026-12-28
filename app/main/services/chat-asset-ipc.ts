import { workspaceGrants } from "./workspace-paths";
import { isPagePlacement } from "./reply-pages";
import { pageStateFile, readPageState } from "./page-state-store";
import { saveLeasedPageState } from "./chat-asset-stream";
import { BrowserWindow, clipboard, dialog, ipcMain, shell, type IpcMainInvokeEvent } from "electron";
import { pastedTextIdForPath, pastedTextStore } from "./pasted-text";
import { isMiBoWorkspace } from "./mibo-workspace";
import { copyFile, readFile, realpath, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import { openBrowserAsset } from "./asset-preview-service";
import { assetFormat, browserAssetMime, type AssetPreview, type AssetVersion } from "../../shared/chat-assets";
import { htmlDelivery } from "./chat-html";
import { fileOpeners } from "./chat-asset-openers";
import { copyInlinePreview } from "./copy-inline-preview";
import { renderChatDiagram } from "./chat-diagram";
import {
  listAssets,
  snapshotFile,
  externalVersionFile,
  hasFileGrant,
  grantFileAccess,
} from "./chat-asset-store";
import { projectAssetVersion, projectAssetHistory, projectDeliveries } from "./chat-asset-catalog";
import { archiveCurrentAsset } from "./chat-asset-archive";
import { broadcast } from "./ipc-broadcast";
import {
  canonicalPolicyPath,
  isWithin,
  pathHitsAny,
  protectedControlPaths,
  protectedCredentialPaths,
} from "./permission/access-policy";
import { getWindowProjectId } from "./window-manager";
import { resolveAssetFile } from "./chat-asset-files";
import { leaseAsset, leaseProjectPage, releaseAsset } from "./chat-asset-stream";
import { projectPagePreview } from "./project-page-preview";
import { t } from "./ui-language";
import { resolveHome } from "../utils/paths";
import type { Store } from "./store";

const run = promisify(execFile);
const targetSchema = z.union([
  z.object({ path: z.string().min(1).max(16384) }),
  z.object({
    assetId: z.string().uuid(),
    version: z.number().int().positive(),
  }),
]);
const placementSchema = z.object({
  sessionId: z.string().min(1).max(256),
  entryId: z.string().min(1).max(256),
  slot: z.number().int().min(-1).max(1000000),
});
const owners = new WeakSet<Electron.WebContents>();

function mainFrameWindow(event: IpcMainInvokeEvent) {
  const wc = event.sender;
  const win = BrowserWindow.fromWebContents(wc);
  if (!win || !event.senderFrame || event.senderFrame !== wc.mainFrame) throw new Error("Invalid window");
  return win;
}

function owner(event: IpcMainInvokeEvent, root: unknown, store: Store) {
  const wc = event.sender;
  const win = mainFrameWindow(event);
  const project = store.getProjects().find((p) => p.id === getWindowProjectId(win.id) && p.path === root);
  if (!project) throw new Error("Project is no longer open");
  if (!owners.has(wc)) {
    owners.add(wc);
    const id = wc.id;
    wc.once("destroyed", () => releaseAsset(id));
  }
  const valid = () =>
    !wc.isDestroyed() && !win.isDestroyed() && getWindowProjectId(win.id) === project.id;
  return { win, project, valid };
}

async function chooseApplication(win: BrowserWindow, file: string) {
  if (process.platform === "win32") {
    await run("rundll32.exe", ["shell32.dll,OpenAs_RunDLL", file]);
    return;
  }
  const mac = process.platform === "darwin";
  const choice = await dialog.showOpenDialog(win, {
    title: t("assets.openWith"),
    defaultPath: mac ? "/Applications" : "/usr/share/applications",
    properties: ["openFile"],
    filters: [{ name: t("assets.application"), extensions: [mac ? "app" : "desktop"] }],
  });
  const selected = choice.filePaths[0];
  if (choice.canceled || !selected) return;
  if (mac) await run("/usr/bin/open", ["-a", selected, file]);
  else await run("gio", ["launch", selected, file]);
}
async function copyFileToClipboard(file: string) {
  if (process.platform === "win32") {
    await run(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-STA",
        "-Command",
        "Add-Type -AssemblyName System.Windows.Forms; $files = New-Object System.Collections.Specialized.StringCollection; [void]$files.Add($env:EM_CLIPBOARD_FILE); [Windows.Forms.Clipboard]::SetFileDropList($files)",
      ],
      { env: { ...process.env, EM_CLIPBOARD_FILE: file } },
    );
    return;
  }
  const url = pathToFileURL(file).href;
  clipboard.writeBuffer(
    process.platform === "darwin" ? "public.file-url" : "text/uri-list",
    Buffer.from(url),
  );
}

export function registerChatAssetIpc(store: Store): void {
  ipcMain.handle("file:pastedText", async (event, source: unknown, action: unknown) => {
    const win = mainFrameWindow(event);
    const id = typeof source === "string" && pastedTextIdForPath(source);
    if (!isMiBoWorkspace(event.sender) || !id || (action !== "read" && action !== "save")) throw new Error("Invalid paste attachment");
    const projectId = getWindowProjectId(win.id);
    const valid = () => !win.isDestroyed() && !event.sender.isDestroyed() && event.senderFrame === event.sender.mainFrame && getWindowProjectId(win.id) === projectId;
    const text = await pastedTextStore().preview(id);
    if (!valid()) throw new Error("Window changed");
    if (action === "read") return text;
    const out = await dialog.showSaveDialog(win, {defaultPath: `pasted-text-${id.slice(0,8)}.txt`, filters: [{name:"TXT",extensions:["txt"]}]});
    if (out.canceled || !out.filePath || !valid()) return false;
    const cwd = store.getProjects().find(project => project.id === projectId)?.path ?? process.cwd();
    const dest = canonicalPolicyPath(out.filePath, cwd);
    if (path.extname(dest).toLowerCase() !== ".txt" || pathHitsAny(dest, [...protectedControlPaths(cwd), ...protectedCredentialPaths()], cwd) || pastedTextIdForPath(dest)) {
      throw new Error("Choose a separate text file");
    }
    await writeFile(dest, text, {mode: 0o600});
    return true;
  });

  async function resolve(event: IpcMainInvokeEvent, root: unknown, raw: unknown, access: "existing" | "preview-click" | "select") {
    const ctx = owner(event, root, store);
    const target = targetSchema.parse(raw);
    let stamp: AssetVersion | undefined;
    if ("assetId" in target) {
      stamp = await projectAssetVersion(ctx.project, target.assetId, target.version);
      if (!stamp.currentFile) {
        const file = await snapshotFile(ctx.project, stamp);
        if (!ctx.valid()) throw new Error("Project changed");
        return {
          ...ctx,
          file,
          stamp,
          name: stamp.filename,
          inside: false,
          workspace: undefined,
          format: assetFormat(stamp.filename)!,
        };
      }
    }
    const { file, inside: primary } = await resolveAssetFile(
      ctx.project.path,
      "path" in target ? target.path : stamp!.sourcePath,
    );
    const grant = primary ? undefined : workspaceGrants(ctx.project.path).find(folder => isWithin(folder.cwd, file));
    const inside = primary || !!grant;
    const valid = () => ctx.valid() && (!grant || workspaceGrants(ctx.project.path).some(folder => folder.id === grant.id));
    if (stamp?.referenceOnly && !inside) throw new Error("File is unavailable");
    // The standalone reader is opened by the user's click. Grant neither
    // background inline reads nor any later native action from that click.
    if (!inside && access !== "preview-click" && !(await hasFileGrant(ctx.project, file))) {
      if (access !== "select") throw new Error("Select the file to open it");
      const selected = await dialog.showOpenDialog(ctx.win, {
        title: t("assets.selectExternal"),
        defaultPath: file,
        properties: ["openFile"],
      });
      if (selected.canceled) return null;
      if (!selected.filePaths[0] || (await realpath(selected.filePaths[0])) !== file)
        throw new Error("Selected file differs from the reference");
      if (!ctx.valid()) throw new Error("Project changed");
      await grantFileAccess(ctx.project, file);
    }
    if (!ctx.valid()) throw new Error("Project changed");
    return {
      ...ctx,
      valid,
      workspace: grant?.cwd,
      file,
      stamp,
      name: path.basename(file),
      inside,
      format: assetFormat(file)!,
    };
  }
  ipcMain.handle("assets:copy-inline-image", (event, root, url) => {
    owner(event, root, store);
    return copyInlinePreview(event.sender, z.string().max(100).parse(url));
  });
  ipcMain.handle("assets:diagram", (event, source) => {
    mainFrameWindow(event);
    return renderChatDiagram(z.string().max(32000).parse(source));
  });
  ipcMain.handle("assets:timeline", (event, root, sid) =>
    listAssets(owner(event, root, store).project, z.string().min(1).max(200).parse(sid), true),
  );
  ipcMain.handle("assets:list", async (event, root, sid) => {
    const { project } = owner(event, root, store);
    const sessionId = z.string().max(200).optional().parse(sid);
    return projectDeliveries(project, sessionId);
  });
  ipcMain.handle("assets:versions", async (event, root, id) => {
    const { project } = owner(event, root, store);
    return projectAssetHistory(project, z.string().uuid().parse(id));
  });
  ipcMain.handle("assets:reference-path", async (event, root, target) => {
    const item = await resolve(event, root, target, "existing");
    if (!item) throw new Error("File is unavailable");
    return item.file;
  });
  ipcMain.handle("assets:archive", async (event, root, raw) => {
    const ctx = owner(event, root, store);
    const target = targetSchema.parse(raw);
    if (!("assetId" in target)) throw new Error("Select a file delivery to archive");
    const source = await projectAssetVersion(ctx.project, target.assetId, target.version);
    const stamp = await archiveCurrentAsset(ctx.project, source, (file) => {
      if (!ctx.valid()) throw new Error("Project changed");
      if (pathHitsAny(file, protectedControlPaths(ctx.project.path), ctx.project.path))
        throw new Error("File is unavailable");
    });
    broadcast("assets:changed", ctx.project.path);
    return stamp;
  });
  ipcMain.handle("assets:save-page-state", (event, root, url, raw) => {
    owner(event, root, store);
    return saveLeasedPageState(event.sender.id, url, raw);
  });
  ipcMain.handle("assets:page-context", async (event, root, target, placement) => {
    const ctx = owner(event, root, store);
    const at = placementSchema.parse(placement);
    const ref = targetSchema.parse(target);
    if (!("assetId" in ref)) return null;
    const stamp = await projectAssetVersion(ctx.project, ref.assetId, ref.version);
    if (!(await isPagePlacement(ctx.project, at, stamp))) return null;
    const state = await readPageState(pageStateFile(ctx.project, at, stamp));
    return ctx.valid() ? (state?.modelContent ?? null) : null;
  });
  ipcMain.handle(
    "assets:preview",
    async (event, root, target, interactive, placement, projectPage): Promise<AssetPreview | null> => {
      if (projectPage === true) {
        const ctx = owner(event, root, store);
        const item = targetSchema.parse(target);
        if (!("path" in item)) throw new Error("Select a project page");
        const grant = workspaceGrants(ctx.project.path).find(folder => isWithin(folder.cwd, path.resolve(ctx.project.path, item.path)));
        const valid = () => ctx.valid() && (!grant || workspaceGrants(ctx.project.path).some(folder => folder.id === grant.id));
        const page = await projectPagePreview(grant?.cwd ?? ctx.project.path, item.path);
        if (!valid()) throw new Error("Project changed");
        return {
          kind: "page", mime: "text/html", name: path.basename(item.path), path: item.path, standalone: true,
          url: leaseProjectPage(page, { owner: event.sender.id, valid }),
        };
      }
      const item = await resolve(event, root, target, interactive === true ? "preview-click" : "existing");
      if (!item) return null;
      const [kind, originalMime] = item.format;
      const diagram = kind === "diagram" && item.stamp && !item.stamp.currentFile;
      const file = diagram ? path.join(path.dirname(item.file), "diagram.svg") : item.file;
      const mime = diagram ? "image/svg+xml" : originalMime;
      let extractedText: string | undefined;
      if (
        kind === "document" &&
        !mime.startsWith("text/") &&
        mime !== "application/pdf" &&
        !item.name.toLowerCase().endsWith(".docx")
      ) {
        const { extractDocumentText } = await import("./doc-extract");
        const result = await extractDocumentText(file);
        if (!result?.ok) throw new Error(result?.message || "Document preview unavailable");
        extractedText = result.text;
      }
      const standalone =
        kind === "page"
          ? item.stamp && !item.stamp.referenceOnly
            ? !item.stamp.currentFile
            : !(await htmlDelivery(file, false)).currentFile
          : undefined;
      if (diagram && (await stat(item.file)).size > 128_000)
        throw new Error("Diagram source is too large");
      const diagramSource = diagram ? await readFile(item.file, "utf8") : undefined;
      const identity = await stat(file);
      if (
        (mime.startsWith("text/") && identity.size > 16 * 1024 * 1024) ||
        (item.name.toLowerCase().endsWith(".docx") && identity.size > 100 * 1024 * 1024)
      )
        throw new Error("File exceeds the inline preview limit");
      if (!item.valid()) throw new Error("Project changed");
      const at = placement === undefined ? undefined : placementSchema.parse(placement);
      const stateFile =
        at && item.stamp && (await isPagePlacement(item.project, at, item.stamp))
          ? pageStateFile(item.project, at, item.stamp)
          : undefined;
      const url = leaseAsset({
        stateFile,
        file,
        mime,
        owner: event.sender.id,
        valid: item.valid,
        identity: { dev: identity.dev, ino: identity.ino },
      });
      return {
        kind,
        mime,
        name: item.name,
        path: item.file,
        url,
        stamp: item.stamp,
        extractedText,
        standalone,
        diagramSource,
      };
    },
  );
  ipcMain.handle("assets:release", (event, url) => {
    if (typeof url === "string") releaseAsset(event.sender.id, url);
  });
  ipcMain.handle("assets:openers", async (event, root, raw) => {
    const { project } = owner(event, root, store);
    const target = targetSchema.parse(raw);
    let file: string;
    if ("path" in target) file = (await resolveAssetFile(project.path, target.path)).file;
    else {
      const record = await projectAssetVersion(project, target.assetId, target.version);
      file = record.currentFile
        ? (await resolveAssetFile(project.path, record.sourcePath)).file
        : await snapshotFile(project, record);
    }
    return fileOpeners(file);
  });
  ipcMain.handle("assets:act", async (event, root, target, action, application) => {
    if (action === "copyPath") {
      const ctx = owner(event, root, store),
        value = targetSchema.parse(target);
      if ("path" in value) {
        clipboard.writeText(path.resolve(ctx.project.path, resolveHome(value.path)));
        return;
      }
    }
    const item = await resolve(event, root, target, "select");
    if (!item) return;
    if (action === "open" && browserAssetMime(item.file)) {
      const projectRoot = item.inside ? item.workspace ?? await realpath(item.project.path) : undefined;
      await openBrowserAsset(event.sender, projectRoot, item.file, item.valid);
      return;
    }
    const shellAction = ["open", "openWith", "reveal", "copyPath", "copyFile"].includes(action);
    const file =
      shellAction && item.stamp && !item.stamp.currentFile
        ? await externalVersionFile(item.project, item.stamp, item.file)
        : item.file;
    if (!item.valid()) throw new Error("Project changed");
    switch (action) {
      case "open": {
        const err = await shell.openPath(file);
        if (err) throw new Error(err);
        break;
      }
      case "openWith": {
        if (!application) await chooseApplication(item.win, file);
        else {
          const allowed = (await fileOpeners(file)).find((a) => a.id === application);
          if (!allowed || !item.valid()) throw new Error("Application unavailable");
          if (process.platform === "darwin") await run("/usr/bin/open", ["-a", allowed.id, file]);
          else if (process.platform === "linux") await run("gio", ["launch", allowed.id, file]);
          else {
            const error = await shell.openPath(file);
            if (error) throw new Error(error);
          }
        }
        break;
      }
      case "reveal":
        shell.showItemInFolder(file);
        break;
      case "copyPath":
        clipboard.writeText(file);
        break;
      case "copyFile":
        await copyFileToClipboard(file);
        break;
      case "copyText": {
        if (item.format[1].startsWith("text/")) {
          if ((await stat(file)).size > 8 * 1024 * 1024) throw new Error("Text exceeds clipboard limit");
          clipboard.writeText(await readFile(file, "utf8"));
        } else if (item.format[0] === "document") {
          const { extractDocumentText } = await import("./doc-extract");
          const result = await extractDocumentText(file);
          if (!result?.ok || result.truncated) throw new Error("Document could not be copied in full");
          if (item.valid()) clipboard.writeText(result.text);
        } else throw new Error("File cannot be copied as text");
        break;
      }
      case "save": {
        const out = await dialog.showSaveDialog(item.win, {
          defaultPath: item.name,
        });
        if (out.canceled || !out.filePath || !item.valid()) break;
        const dest = canonicalPolicyPath(out.filePath, item.project.path);
        if (
          pathHitsAny(
            dest,
            [...protectedControlPaths(item.project.path), ...protectedCredentialPaths()],
            item.project.path,
          )
        )
          throw new Error("Choose a destination outside managed configuration");
        if ((await realpath(file)) !== file) throw new Error("Source file changed");
        if (dest !== file) await copyFile(file, dest);
        break;
      }
      default:
        throw new Error("Unsupported file action");
    }
  });
}
