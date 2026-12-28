import type { BotHost } from "./mintbot-lifecycle";
import { z } from "zod";
import type { MintBotInputs } from "./mintbot-inputs";
import type { MintBotTimeline } from "./mintbot-timeline";
import path from "node:path";
import { readFileSync } from "node:fs";
import { dialog, shell } from "electron";
import { throwSignal } from "./mibo-file-throw";
import { sameDeliveredFile, noteExtensions } from "./agent-materials";
import { readMiBoReceiptBytes } from "./mibo-file-source";
import { maxMiBoInlineBytes, type MiBoFileStore, type MiBoFileReceipt } from "./mibo-file-store";
import type { MintBotHandoff } from "./mintbot-handoff";
import type { MiBoDeviceDirectory } from "./mibo-modules";

type CheckClient = (event: Electron.IpcMainInvokeEvent) => void;

export function registerDeliveryHandlers(
  host: Pick<BotHost, "handle" | "active" | "generation">,
  ctx: {
    botOnly: CheckClient;
    draftOwner: (event: Electron.IpcMainInvokeEvent) => string;
    headless?: { devices?: MiBoDeviceDirectory };
    canUseProjects: (clientId?: string) => boolean;
    inputs: MintBotInputs;
    timeline: MintBotTimeline;
    ledger: MintBotHandoff;
    deliveredFiles: MiBoFileStore;
    deliveryId: (owner: string, operation: string) => string;
    archiveSavedFile: (
      file: { path: string; identity: string },
      owner: string,
      id: string,
      digest?: string,
    ) => Promise<MiBoFileReceipt>;
  },
) {
  const { generation } = host,
    ipcMain = host;
  const {
    botOnly,
    draftOwner,
    headless,
    canUseProjects,
    inputs,
    timeline,
    ledger,
    deliveredFiles,
    deliveryId,
    archiveSavedFile,
  } = ctx;
  function assertDeliveryAccess(event: Electron.IpcMainInvokeEvent, privateContent: boolean) {
    const client = draftOwner(event);
    if ((headless?.devices && !headless.devices.get(client)) || (!privateContent && !canUseProjects(client)))
      throw new Error("此设备没有文件访问权限。");
  }
  function storedDelivery(event: Electron.IpcMainInvokeEvent, id: unknown) {
    botOnly(event);
    const key = z.uuid().parse(id),
      file = inputs.deliveredFile(key),
      stored = deliveredFiles.get(key);
    if (
      !file ||
      file.identity !== "host-blob" ||
      !stored ||
      stored.owner !== file.owner ||
      (!inputs.currentDelivery(file.owner) &&
        !ledger.hasPublishedMainEvent(file.owner) &&
        !ledger.all().some((row) => row.runId === file.owner))
    )
      throw new Error("文件不属于当前对话或已失效。");
    if (headless) assertDeliveryAccess(event, inputs.privateChatDigest(key) === stored.sha256);
    return stored;
  }
  // Internal gateway method; not a public chat method. The target is selected by the authenticated socket registry.
  if (headless)
    ipcMain.handle("mintbot:pet-throw-check", async (event, raw: unknown, recipient: unknown) => {
      const signal = throwSignal.parse(raw),
        target = z.uuid().parse(recipient);
      if (
        signal.generation !== generation ||
        !(await timeline.hasDelivery(signal.messageRef, signal.fileId)) ||
        !host.active()
      )
        return false;
      storedDelivery(event, signal.fileId);
      storedDelivery({ miboClientId: target } as unknown as Electron.IpcMainInvokeEvent, signal.fileId);
      return true;
    });
  async function downloadableDelivery(event: Electron.IpcMainInvokeEvent, id: unknown) {
    botOnly(event);
    const key = z.uuid().parse(id);
    const source = inputs.deliveredFile(key);
    if (!source || source.identity === "host-blob") return storedDelivery(event, key);
    // Opening a save_file card must not publish a new chat attachment. Cache
    // the verified bytes behind its existing ID for the streaming route.
    const digest = inputs.privateChatDigest(key);
    if (!digest || !inputs.currentDelivery(source.owner)) throw new Error("文件没有私聊交付凭证。");
    assertDeliveryAccess(event, true);
    const snapshotId = deliveryId(source.owner, "saved/" + key);
    const snapshot =
      deliveredFiles.get(snapshotId) ?? (await archiveSavedFile(source, source.owner, snapshotId, digest));
    assertDeliveryAccess(event, true);
    if (
      !host.active() ||
      !inputs.currentDelivery(source.owner) ||
      snapshot.owner !== source.owner ||
      snapshot.sha256 !== digest
    )
      throw new Error("文件回执已失效。");
    return { ...snapshot, id: key };
  }
  ipcMain.handle("mintbot:delivery-download", downloadableDelivery);
  ipcMain.handle("mintbot:delivery-info", async (event, id: unknown) => {
    const { id: key, name, size, sha256 } = await downloadableDelivery(event, id);
    return { id: key, name, size, sha256 };
  });
  ipcMain.handle("mintbot:open-delivery", async (event, id: unknown) => {
    const archived = deliveredFiles.get(z.uuid().parse(id));
    if (archived) {
      const file = storedDelivery(event, id);
      if (headless) {
        if (file.size > maxMiBoInlineBytes) throw new Error("文件过大，需使用支持流式下载的客户端保存原件。");
        return { name: file.name, base64: readFileSync(file.path).toString("base64") };
      }
      const target = await dialog.showSaveDialog({ defaultPath: path.basename(file.name) });
      if (!target.canceled && target.filePath)
        await (await import("node:fs/promises")).copyFile(file.path, target.filePath);
      return;
    }
    botOnly(event);
    const key = z.uuid().parse(id),
      privateDigest = inputs.privateChatDigest(key);
    if (headless) assertDeliveryAccess(event, !!privateDigest);
    const file = inputs.deliveredFile(key);
    if (
      !file ||
      (!inputs.currentDelivery(file.owner) &&
        !ledger.hasPublishedMainEvent(file.owner) &&
        !ledger.all().some((row) => row.runId === file.owner)) ||
      !sameDeliveredFile(file.path, file.identity)
    )
      throw new Error("交付文件已经移动或替换。");
    if (headless) {
      const bytes = await readMiBoReceiptBytes(file, privateDigest);
      assertDeliveryAccess(event, !!privateDigest);
      return { name: path.basename(file.path), base64: bytes.toString("base64") };
    }
    if (noteExtensions.slice(0, 2).includes(path.extname(file.path).toLowerCase())) {
      const error = await shell.openPath(file.path);
      if (error) throw new Error(error);
    } else shell.showItemInFolder(file.path);
  });
  return storedDelivery;
}
