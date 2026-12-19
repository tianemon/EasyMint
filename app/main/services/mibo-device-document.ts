import { createHash } from "node:crypto";
import { lstatSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { miBoDocumentWrite } from "../../shared/mibo-runtime";
import { checkedFile, documentsDirectory, sameDeliveredFile, writeTextFile } from "./agent-materials";
import { readMiBoReceiptBytes } from "./mibo-file-source";
import { validateOrdinaryFolder } from "./mibo-ordinary-files";
import { atomicWrite, lockConfigDirectory, readText } from "./native-config-storage";

// Only recent operation identities, never the document body or an absolute path.
const maxReceipts = 128;
const receipts = z.array(z.object({
  grant: z.uuid(), operationId: z.uuid(), name: z.string(), sha256: z.string(), identity: z.string(),
})).max(maxReceipts);
const denied = "请在目标电脑的 MiBo 设备设置中开启「操作电脑」。";
const uncertain = "请在目标电脑的「文档/MiBo」核对保存结果，未尝试覆盖已有文件。";

/** Desktop only. Acquire the same lock used for revocation until exclusive creation and durable receipt finish. */
export async function saveDeviceDocument(directory: string, getGrant: () => string | undefined,
  payload: unknown, expiresAt: number, signal: AbortSignal) {
  const request = miBoDocumentWrite.safeParse(payload);
  if (!request.success) throw new Error("请提供单个 .md 或 .txt 文件名和 64 KiB 内的 UTF-8 文本。");
  const { operationId, name, content } = request.data;
  const size = Buffer.byteLength(content);
  const sha256 = createHash("sha256").update(content).digest("hex");
  const result = { name, size, sha256, stored: true as const };
  const check = () => {
    signal.throwIfAborted();
    if (Date.now() >= expiresAt) throw new Error("设备指令已过期。");
    try { return getGrant(); } catch { return undefined; }
  };
  const grant = check();
  if (!grant) throw new Error(denied);
  const ledger = path.join(directory, "document-receipts.json");
  let replay: { path: string; identity: string } | undefined;
  let failure = uncertain;
  try {
    const unlock = lockConfigDirectory(directory);
    try {
      const history = receipts.parse(JSON.parse(readText(ledger) ?? "[]"));
      const prior = history.find(row => row.grant === grant && row.operationId === operationId);
      const root = validateOrdinaryFolder(documentsDirectory());
      const relative = path.join("MiBo", name);
      const target = checkedFile(root, relative, true);
      if (check() !== grant) throw new Error(denied);
      if (prior) {
        if (prior.name !== name || prior.sha256 !== sha256) {
          failure = "同一保存请求的文件名或内容已改变。";
          throw new Error(failure);
        }
        if (!sameDeliveredFile(target, prior.identity) || lstatSync(target).size !== size) throw new Error(uncertain);
        replay = { path: target, identity: prior.identity };
      } else {
        if (lstatSync(target, { throwIfNoEntry: false })) {
          failure = "文件已存在，请使用新文件名。";
          throw new Error(failure);
        }
        // The shared primitive checks policy, symlinks, inode and link count, uses O_EXCL and fsync.
        const saved = writeTextFile(root, relative, "create", content);
        if (saved.size !== size || !sameDeliveredFile(saved.path, saved.identity)) throw new Error(uncertain);
        history.push({ grant, operationId, name, sha256, identity: saved.identity });
        atomicWrite(ledger, JSON.stringify(history.slice(-maxReceipts)));
      }
    } finally { unlock(); }
    if (replay) await readMiBoReceiptBytes(replay, sha256);
  } catch {
    // The wire carries errors verbatim. OS errors can include the local path.
    if (check() !== grant) throw new Error(denied);
    throw new Error(failure);
  }
  if (check() !== grant) throw new Error(denied);
  return result;
}
