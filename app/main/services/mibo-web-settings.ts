import { createHmac, randomBytes } from "node:crypto";
import { z } from "zod";
import { WEB_ACCESS_PROVIDERS, WEB_FETCH_PROVIDERS, type MiBoWebStatus, type WebAccessProvider, type WebAccessSettings } from "../../shared/web-access";
import type { Store } from "./store";

// Local hosts used to serialize every capability, including web:false,
// whenever *any* switch changed. Keep explicit opt-outs distinct going forward.
export function localWebEnabled(saved: Record<string, unknown>): boolean {
  if (saved.web !== false) return true;
  return saved.webExplicit !== true &&
    ["project-read", "project-work", "dispatch", "memory", "schedule", "host-info"]
      .every(id => typeof saved[id] === "boolean");
}

const provider = z.enum(WEB_ACCESS_PROVIDERS);
const binding = { instanceId: z.uuid(), revision: z.string().regex(/^[a-f0-9]{64}$/u) };
const key = z.string().trim().min(1).max(512).regex(/^[\x21-\x7e]+$/u);
const update = z.union([
  z.object({ ...binding, action: z.literal("saveKey"), provider, key }).strict(),
  z.object({ ...binding, provider, fetchProvider: z.enum(WEB_FETCH_PROVIDERS), keys: z.partialRecord(provider, key) }).strict(),
]);

export function miBoWebSettings(store: Pick<Store, "getWebAccessSettings" | "saveHostWebAccess">, instanceId: string) {
  const revisionKey = randomBytes(32);
  const revision = (settings: WebAccessSettings) => createHmac("sha256", revisionKey).update(JSON.stringify(settings)).digest("hex");
  function status(settings: WebAccessSettings): MiBoWebStatus {
    return { instanceId, revision: revision(settings), provider: settings.provider, fetchProvider: settings.fetchProvider,
      keyLengths: Object.fromEntries(WEB_ACCESS_PROVIDERS.map(id => [id, settings.keys[id].length])),
      configured: Object.fromEntries(WEB_ACCESS_PROVIDERS.map(id => [id, Boolean(settings.keys[id])])) as Record<WebAccessProvider, boolean> };
  }

  function persist(before: WebAccessSettings, next: WebAccessSettings, canManage: () => boolean) {
    if (!canManage()) throw new Error("设备已失去管理权限，未保存。");
    let saved: boolean;
    try { saved = store.saveHostWebAccess(before, next); }
    catch { throw new Error("主机未能写入服务配置，原配置未更改。"); }
    if (!saved) throw new Error("主机服务配置已被其他设备修改，请重新打开设置再试。");
  }

  return {
    read: () => status(store.getWebAccessSettings()),
    async save(input: unknown, canManage: () => boolean): Promise<MiBoWebStatus> {
      if (!canManage()) throw new Error("请从管理设备修改 MiBo 设置。");
      const parsed = update.safeParse(input);
      if (!parsed.success) throw new Error("服务配置无效。请检查供应商与 API Key 后重试。");
      const { data } = parsed;
      if (data.instanceId !== instanceId) throw new Error("目标 MiBo 主机已切换，未保存。");
      const before = store.getWebAccessSettings();
      if (data.revision !== revision(before)) throw new Error("主机服务配置已更新，请重新打开设置再试。");
      if ("action" in data) {
        // Saving a supplier credential is distinct from routing search or page extraction to it.
        const next = { ...before, keys: { ...before.keys, [data.provider]: data.key } };
        persist(before, next, canManage);
        return status(next);
      }
      if (Object.keys(data.keys).some(id => id !== data.provider && id !== data.fetchProvider)) {
        throw new Error("仅可修改当前所选供应商的 API Key。");
      }
      const next = { provider: data.provider, fetchProvider: data.fetchProvider, keys: { ...before.keys, ...data.keys } };
      if (next.provider !== before.provider && !next.keys[next.provider]) {
        throw new Error("请先保存所选联网搜索服务的 API Key。");
      }
      if (next.fetchProvider !== before.fetchProvider && next.fetchProvider !== "off" && !next.keys[next.fetchProvider]) {
        throw new Error("请先保存所选网页抓取服务的 API Key。");
      }
      if (revision(next) !== data.revision) persist(before, next, canManage);
      return status(next);
    },
  };
}
