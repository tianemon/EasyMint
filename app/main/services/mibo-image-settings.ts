import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { Store } from "./store";
import { atomicWrite } from "./native-config-storage";
import { getNativeConfig } from "./native-config";
import { imageToolsAvailable, parseNativeAiSettings, type NativeAiEdit } from "../../shared/native-ai";
import type { MiBoImageSettings } from "../../shared/mintbot";

const selection = z.object({ enabled: z.boolean(), source: z.enum(["own", "easymint"]) }).strict();
export function miBoImageSettings(host: Store, local: boolean) {
  const file = path.join(host.getDataDir(), "mintbot", "image-source.json");
  // The local host has its own model directory even though its chat lives under EasyMint.
  const own = local ? new Store(host.getModelDataDir()) : host;
  // Never copy desktop credentials implicitly, including on upgrade from shared mode.
  function loadSelection() {
    if (existsSync(file)) {
      try {
        const saved = selection.parse(JSON.parse(readFileSync(file, "utf8")));
        if (saved.source === "own") return saved;
      } catch {
        console.warn("[MiBo] 无法读取生图设置，生图已暂停。");
      }
    }
    return { enabled: false, source: "own" as const };
  }
  let state = loadSelection();
  function current() {
    return state.enabled && imageToolsAvailable(own.getSettings().nativeAi) ? own : undefined;
  }
  async function read(): Promise<MiBoImageSettings> {
    const repo = await getNativeConfig(host);
    const runtime = await repo.getRuntime();
    const settings = own.getSettings().nativeAi ?? {};
    const { autoRouting: _, ...images } = settings;
    const apiProviders = repo.view().apiProviders;
    const entry = (m: { id: string; provider: string; name: string }) => ({
      model: m.id,
      name: m.name,
      provider: m.provider,
      custom: m.provider.startsWith("em-image-"),
    });
    return {
      ...state,
      nativeAi: {
        ...images,
        customImages: images.customImages?.map((e) => ({ ...e, apiKey: "", keyConfigured: !!e.apiKey, keyLength: e.apiKey?.length ?? 0 })),
      },
      apiProviders: {
        ...apiProviders,
        configs: Object.fromEntries(
          Object.entries(apiProviders.configs).map(([id, c]) => [
            id,
            {
              id,
              name: c.name,
              createdAt: c.createdAt,
              presetId: c.presetId,
              baseUrl: c.baseUrl,
              authType: c.authType,
              model: c.model,
              models: [],
              apiKey: "",
              keyConfigured: !!c.apiKey,
              keyLength: c.apiKey?.length ?? 0,
            },
          ]),
        ),
      },
      catalog: {
        chat: [],
        image: (await runtime.getAvailableOfType("image")).filter((m) => !m.id.endsWith("-vector")).map(entry),
        relay: runtime
          .getModelsOfType("image", "openrouter")
          .filter((m) => !m.id.endsWith("-vector"))
          .map(entry),
      },
    };
  }
  async function save(raw: unknown, canManage: () => boolean) {
    if (!canManage()) throw new Error("当前设备没有管理权限。");
    if (!raw || typeof raw !== "object" || !("changes" in raw)) {
      const next = selection.parse(raw);
      if (next.source !== "own") throw new Error("请从 EasyMint 导入生图配置。");
      atomicWrite(file, JSON.stringify(next));
      state = next;
      return;
    }
    const edit = structuredClone(raw) as NativeAiEdit;
    if (
      Object.keys(edit.changes).some(
        (k) => !["imageModel", "imagePrompts", "imageDefaults", "customImages"].includes(k),
      )
    )
      throw new Error("请先选择 MiBo 独立配置");
    const repo = await getNativeConfig(host);
    const current = own.getSettings().nativeAi ?? {};
    const changes = { ...edit.changes, imageEnabled: true };
    // A masked credential can only be retained on the same host endpoint.
    for (const part of [edit.base, changes]) {
      if (!Array.isArray(part.customImages)) continue;
      part.customImages = part.customImages.map((e) => {
        const old = current.customImages?.find((item) => item.id === e.id);
        if (e.apiKey || e.keySource || !old?.apiKey) return e;
        if (e.baseUrl !== old.baseUrl || e.protocol !== old.protocol || e.path !== old.path)
          throw new Error("地址或协议已变化，请重新填写 API Key");
        return { ...e, apiKey: old.apiKey };
      });
    }
    if (!canManage()) throw new Error("管理权限或生图配置已变更。");
    await repo.setNativeAi({
      importedId: edit.importedId,
      base: { ...parseNativeAiSettings(edit.base), imageEnabled: current.imageEnabled },
      changes,
    });
  }
  return { current, read, save };
}
