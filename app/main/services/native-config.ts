import { codexContextWindows } from "../../shared/codex-context";
import {sharedImageUrl} from "../../shared/image-providers";
import { type NativeAiEdit, sameImagePrompt, mergeNativeAiEdit, type CustomImageEndpoint, AUTO_MODEL_ID, CUSTOM_IMAGE_PREFIX, parseNativeAiSettings } from "../../shared/native-ai";
import { configureAutoModelRouting, hasBusyRoutingSession } from "./auto-model-routing";
import { syncCustomImageProviders } from "./custom-image-provider";
/** Pi files are the configuration source. ProviderConfig is only an EM view model. */
import path from "node:path";
import fs from "node:fs";
import type { PiChoices } from "../../shared/pi-config-import";
import type { ImportControl } from "./pi-import-plan";
import { buildPiImport, probePiImport } from "./pi-config-import";
import { createHash } from "node:crypto";
import type { Model, Api } from "@earendil-works/pi-ai";
import { getPiConfigSdk } from "./pi-config-sdk";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { normalizeExtraModels, type ApiProvidersData, type ProviderConfig } from "../../shared/platform-presets";
import { THINKING_ORDER } from "../../shared/thinking-levels";
import { registerGoogleAiUltra } from "./google-ai-ultra";
import { Store, registerNativeSettingsView } from "./store";
import { getModelRuntimeClass } from "./pi-sdk";
import { getProviderStaticModels } from "./pi-init-static";
import { NativeConfigStorage, readText, type JsonObject } from "./native-config-storage";
import { EM_PATH, EM_SCHEMA_VERSION, getPath, setPath } from "./em-settings-schema";

const repositories = new Map<string, Promise<NativeConfig>>();
const chatEntry = (entry: JsonObject) => !entry?.type || entry.type === "chat";
const PARAM_FIELDS = ["name", "contextWindow", "maxTokens", "reasoning", "input", "thinkingLevelMap"];
function validateDefaults(settings: JsonObject): void {
  for (const key of ["defaultProvider", "defaultModel"]) {
    if (settings[key] !== undefined && typeof settings[key] !== "string") throw new Error(`原生设置 ${key} 必须是字符串`);
  }
  if (settings.defaultThinkingLevel !== undefined && !(THINKING_ORDER as readonly unknown[]).includes(settings.defaultThinkingLevel)) throw new Error("原生默认思考等级无效");
}
function endpointAddress(raw?: string) {
  if (!raw) return;
  try { return new URL(raw).href.replace(/\/+$/, ""); }
  catch { return raw; }
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
// pi 0.86 permits provider.name in its schema but its composer rejects name alone.
// Empty headers are a neutral native override; no catalog values are copied.
function ensureNativeProvider(provider: JsonObject): void {
  if (!provider.models?.length && !provider.baseUrl && !provider.headers && !provider.compat &&
      !Object.keys(provider.modelOverrides ?? {}).length && !provider.apiKey && !provider.oauth && provider.authHeader === undefined) provider.headers = {};
}
export const nativeProviderId = (cfg: ProviderConfig) => cfg.presetId === "custom" ? cfg.id : cfg.presetId;

/**
 * 模型运行时首次就绪的回调（进程级、只发一次）。
 *
 * 用途：启动首屏那次 `settings:get` 拿到的是**按文件降级**的原生视图（runtime 还没建），
 * 少的只是「运行时才发现的内置 provider / 动态模型」。运行时建好后广播一次，让渲染层重取，
 * 把降级结果换成完整结果——否则用户会一直看到不完整的模型列表直到下次写设置。
 */
let runtimeReadyNotified = false;
let runtimeReadyNotifier: (() => void) | null = null;
export function setNativeRuntimeReadyNotifier(fn: (() => void) | null): void {
  runtimeReadyNotifier = fn;
}
function notifyRuntimeReady(): void {
  if (runtimeReadyNotified) return;
  runtimeReadyNotified = true;
  try { runtimeReadyNotifier?.(); } catch { /* 通知失败不影响配置读写 */ }
}

export function getNativeConfig(store: Store): Promise<NativeConfig> {
  const dir = store.getModelDataDir();
  let pending = repositories.get(dir);
  if (!pending) {
    pending = NativeConfig.create(store).catch(error => { repositories.delete(dir); throw error; });
    repositories.set(dir, pending);
  }
  return pending;
}

export class NativeConfig {
  readonly storage: NativeConfigStorage;
  readonly files: { models: string; auth: string; settings: string; em: string };
  private runtime?: ModelRuntime;
  private runtimePending: Promise<ModelRuntime> | null = null;
  private fingerprint = "";
  private initialModel: Model<Api> | undefined;
  private queue: Promise<unknown> = Promise.resolve();
  private constructor(readonly store: Store) {
    this.storage = new NativeConfigStorage(store.getModelDataDir());
    this.files = {
      models: path.join(this.storage.agentDir, "models.json"),
      auth: path.join(this.storage.agentDir, "auth.json"),
      settings: path.join(this.storage.agentDir, "settings.json"),
      em: path.join(this.storage.dataDir, "em-settings.json"),
    };
  }
  static async create(store: Store): Promise<NativeConfig> {
    const repo = new NativeConfig(store);
    await repo.storage.initialize();
    await repo.migrate();
    // **刻意不在这里 await refresh()**：refresh 会 `import("@earendil-works/pi-coding-agent")`
    // （整包入口静态可达 994 个模块，Windows 冷启动实测 7~10 秒）。窗口创建后渲染层第一个
    // settings:get 就等在这条链上，用户看到的是「界面出来了但没用」。
    // 现在 create 只做「读文件 + 一次性迁移」（毫秒级），模型运行时由 prewarm / 首条消息 /
    // 设置页按需触发（见 getRuntime）。视图在 runtime 未就绪时按文件降级，见 view()。
    registerNativeSettingsView(repo.storage.dataDir, () => repo.view());
    return repo;
  }
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.queue.then(fn);
    this.queue = next.catch(() => {});
    return next;
  }
  private revision(includeCredentials = true): string {
    // 归一化「空文件 / 空对象」与「文件不存在」为同一状态。
    // 原因：Pi SDK 首次建立模型运行时会把 auth.json / models.json 落成 `{}`。启动首屏那次
    // view() 在它之前算 revision，不归一化的话用户打开设置页第一次保存就会被误判成
    // 「配置已被外部修改」（实测报错：供应商配置已更新，请重新打开设置后保存）。
    const sameState = (value: unknown): unknown => {
      if (value === null || value === undefined) return "";   // readText 缺文件返回 null
      if (typeof value === "string") {
        const trimmed = value.trim();
        if (!trimmed) return "";
        try {
          const parsed = JSON.parse(trimmed);
          return parsed && typeof parsed === "object" && !Array.isArray(parsed) && Object.keys(parsed).length === 0
            ? "" : trimmed;
        } catch { return trimmed; }
      }
      return value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === 0
        ? "" : value;
    };
    const em = this.storage.read(this.files.em);
    return createHash("sha256").update(JSON.stringify([
      readText(this.files.models), includeCredentials ? readText(this.files.auth) : null, readText(this.files.settings),
      em.miboAwaitingProvider,
      getPath(em, EM_PATH.providerPreferences),
      getPath(em, EM_PATH.capabilityNativeAi),
    ].map(sameState))).digest("hex");
  }
  /** An in-flight request may refresh its OAuth token without changing the model route. */
  modelConfigRevision(includeCredentials = true): string { return this.revision(includeCredentials); }
  private originals() { return new Map(Object.values(this.files).map(file => [file, readText(file)])); }
  // Resolve a shared key only for its original provider and address. Never persist the copy.
  private imageEndpoints(items: CustomImageEndpoint[] = []) {
    return items.map(item => {
      const id = item.keySource;
      if (!id || item.protocol==="template") return item;
      const provider = this.storage.read(this.files.models).providers?.[id];
      const auth = this.storage.read(this.files.auth)[id];
      const url = sharedImageUrl(item.protocol,id,provider?.baseUrl);
      const apiKey = auth?.type === "api_key" ? auth.key : provider?.apiKey;
      return { ...item, apiKey: url === item.baseUrl && typeof apiKey === "string" ? apiKey : "" };
    });
  }

  async refresh(): Promise<ModelRuntime> {
    this.storage.assertReady();
    const revision = this.revision();
    if (this.runtime && revision === this.fingerprint) return this.runtime;
    const MR = await getModelRuntimeClass();
    // Keep one runtime identity: existing AgentSessions also hold this object.
    // Replacing it would leave their provider/auth composition on an old snapshot.
    const runtime = this.runtime ?? await MR.create({
      modelsPath: this.files.models, authPath: this.files.auth,
      modelsStorePath: path.join(this.storage.agentDir, "models-store.json"), allowModelNetwork: false,
      refreshOnCreate: false, // Host provider overrides must precede credential refresh.
    });
    if (!this.runtime) await registerGoogleAiUltra(runtime);
    if (this.runtime) await runtime.refresh({ allowNetwork: false });
    const error = runtime.getError();
    if (error) throw new Error(`无法读取 pi 模型配置：${error}`);
    const nativeAi = parseNativeAiSettings(getPath(this.storage.read(this.files.em), EM_PATH.capabilityNativeAi));
    syncCustomImageProviders(runtime, this.imageEndpoints(nativeAi.customImages));
    configureAutoModelRouting(runtime, nativeAi);
    const settings = this.storage.read(this.files.settings);
    validateDefaults(settings);
    const sdk = await getPiConfigSdk();
    this.initialModel = this.storage.read(this.files.em).miboAwaitingProvider === true ? undefined : (await sdk.findInitialModel({ scopedModels: [], isContinuing: false,
      defaultProvider: settings.defaultProvider, defaultModelId: settings.defaultModel,
      defaultThinkingLevel: settings.defaultThinkingLevel, modelThinkingLevels: settings.modelThinkingLevels, modelRuntime: runtime })).model;
    this.runtime = runtime;
    this.fingerprint = revision;
    notifyRuntimeReady();
    return runtime;
  }
  getDefaultModel() { return this.initialModel ?? null; }
  /**
   * 取模型运行时（首次会加载 Pi SDK）。并发调用合并到同一个 promise：启动期 prewarm、
   * 会话初始化、首条消息可能同时来，重复进 serial 队列只会重复跑 refresh。
   */
  async getRuntime(): Promise<ModelRuntime> {
    if (this.runtime && this.fingerprint === this.revision()) return this.runtime;
    if (!this.runtimePending) {
      this.runtimePending = this.serial(() => this.refresh()).finally(() => { this.runtimePending = null; });
    }
    return this.runtimePending;
  }
  view(): { apiProviders: ApiProvidersData; chatThinkingLevel: string; model?: string; availableModels: string[] } {
    const models = this.storage.read(this.files.models).providers ?? {};
    const auth = this.storage.read(this.files.auth);
    const settings = this.storage.read(this.files.settings);
    const em = this.storage.read(this.files.em);
    const preferences = (getPath(em, EM_PATH.providerPreferences) ?? {}) as JsonObject;
    // 模型运行时可能还没建（启动首屏就不再等 SDK）。此时按「文件里的真源 + 内置静态目录」降级：
    // 少的只是运行时才发现的那一层（凭环境变量注入凭据的内置 provider、运行时合并出的动态模型）。
    // 这不是落盘数据：投影字段（apiProviders/model/availableModels）本来就不写盘，
    // writeEmSettings 在有原生视图时还会主动删掉它们，所以降级结果不会污染配置文件。
    const runtime = this.runtime;
    // 自定义生图端点是内部 provider：不投影成供应商条目，否则会和「添加供应商」的重复判定、
    // 编辑、删除纠缠（它们既不在 models.json 也没有 auth.json 凭据，投影出来的条目是空壳）。
    const internal = (id: string) => id.startsWith(CUSTOM_IMAGE_PREFIX);
    const ids = new Set<string>([...Object.keys(models), ...Object.keys(auth), ...Object.keys(preferences)].filter(id => !internal(id)));
    // 默认供应商只在**真实存在**时才纳入列表：settings.json 被外部改过（或跨版本混用）时它可能
    // 是一个早就删掉的 id，无条件 add 会让界面上多出一个点不开的空壳条目（无凭据、无模型——
    // 实测过：删掉供应商后手改 defaultProvider，列表里就多一条）。三处声明与 runtime 都不认识
    // 它就判为悬空、不纳入；模型侧另有回落（findInitialModel 会挑一个可用的），不受影响。
    if (settings.defaultProvider && !internal(settings.defaultProvider)
      && (models[settings.defaultProvider] || auth[settings.defaultProvider]
        || preferences[settings.defaultProvider] || runtime?.getProvider(settings.defaultProvider))) {
      ids.add(settings.defaultProvider);
    }
    if (runtime) for (const p of runtime.getProviders()) if (!internal(p.id) && runtime.hasConfiguredAuth(p.id)) ids.add(p.id);
    const configs: Record<string, ProviderConfig> = {};
    const revision = this.revision();
    const effectiveProvider = this.initialModel?.provider ?? settings.defaultProvider;
    for (const id of ids) {
      const provider = runtime?.getProvider(id);
      const raw = models[id] ?? {};
      const pref = preferences[id] ?? {};
      const list: ReadonlyArray<{ id: string }> = runtime?.getModels(id) ?? this.staticModels(id, raw);
      const isBuiltin = getProviderStaticModels(id).size > 0;
      // 保存过的新默认模型可能已经在该供应商的偏好里，但旧 settings 默认模型仍悬挂。
      // 仅对未实际启用的旧默认供应商恢复明确保存且仍存在的模型，不随意选其他模型。
      const defaultModel = settings.defaultProvider === id
        ? (this.store.useMintModelDefaults && runtime && this.initialModel?.provider !== id
          && !list.some(item => item.id === settings.defaultModel)
          && list.some(item => item.id === pref.lastModel) ? pref.lastModel : settings.defaultModel ?? "")
        : pref.lastModel ?? list[0]?.id ?? "";
      configs[id] = {
        id, nativeRevision: revision, presetId: isBuiltin ? id : "custom",
        name: raw.name ?? provider?.name ?? id,
        // Preserve references (!command / ENV_VAR) as references; never resolve them in the UI.
        apiKey: auth[id]?.type === "api_key" ? auth[id].key : raw.apiKey ?? "",
        authType: auth[id]?.type === "oauth" ? "oauth" : "api_key",
        model: this.initialModel?.provider === id ? this.initialModel.id : defaultModel,
        models: list.map(m => m.id), createdAt: pref.createdAt ?? 0,
        baseUrl: raw.baseUrl, apiType: raw.api,
        extraModels: (raw.models ?? []).filter(chatEntry).map((m: JsonObject) => {
          const effective = list.find(item => item.id === m.id);
          return Object.fromEntries(["id", ...PARAM_FIELDS].map(key => [key, m[key] ?? (effective as any)?.[key]]));
        }),
        modelOverrides: raw.modelOverrides,
      };
    }
    // 运行时未就绪时没有 findInitialModel 的「挑一个真实可用供应商」结论，这里按
    // 「第一个有模型的供应商」顶上——否则首屏会显示「无可用供应商」，比实际状态更糟。
    // 运行时建好后该结论会被 findInitialModel 覆盖（见 refresh + nativeReady 重取）。
    const current = em.miboAwaitingProvider === true ? null : effectiveProvider && configs[effectiveProvider]
      ? effectiveProvider
      : Object.keys(configs).find(id => (configs[id]?.models.length ?? 0) > 0) ?? null;
    return {
      apiProviders: { current, configs, revision },
      chatThinkingLevel: settings.defaultThinkingLevel ?? "medium",
      model: current ? configs[current]?.model : settings.defaultModel, availableModels: current ? configs[current]!.models : [],
    };
  }

  /** runtime 未就绪时的模型列表降级：内置静态目录 ∪ 用户手写在 models.json 里的模型。 */
  private staticModels(id: string, raw: JsonObject): Array<{ id: string }> {
    const seen = new Set<string>();
    const out: Array<{ id: string }> = [];
    const extra = Array.isArray(raw.models) ? raw.models : [];
    for (const candidate of [...getProviderStaticModels(id).keys(), ...extra.filter(chatEntry).map(m => (m as JsonObject | undefined)?.id)]) {
      if (typeof candidate !== "string" || !candidate || seen.has(candidate)) continue;
      seen.add(candidate);
      out.push({ id: candidate });
    }
    return out;
  }

  /**
   * 先完成两段一次性迁移，再处理 SDK 兼容配置。**前两段顺序不能颠倒**：先重排 em-settings.json 的结构，再跑 pi 原生真源迁移——
   * 后者读写的 `providerPreferences` 等字段要到第一步之后才位于新路径上；反过来的话它会读不到，
   * 会把用户已有的供应商 UI 元数据当成"没有"而重建。
   */
  private async migrate(): Promise<void> {
    this.assertSupportedVersions();
    // 最后清掉会话缓存里指向「已不存在的供应商」的绑定。**刻意不设版本标记**——它幂等、
    // 只在真有悬挂时才写盘，而且必须能覆盖「迁移之后才产生的悬挂」（删供应商发生在任意时刻，
    // 不是一次性事件）。原生迁移只改写「在本次迁移映射里」的 id，管不到后续的悬挂。
    await this.pruneDanglingSessionRefs();
  }

  /**
   * 版本检查：任一标记高于本版支持值就拒绝加载，且**不碰文件**。
   * 必须独立于具体迁移步骤——否则第一步已经改了文件、第二步才发现版本过高，
   * 就把"拒绝新版本、原文件保持原样"这条承诺破坏了。
   */
  private assertSupportedVersions(): void {
    const em = this.storage.read(this.files.em);
    // 0.28 之前的扁平结构：供应商与凭据都在顶层。本版本不再迁移，直接拒绝，
    // 否则读出来等于"没有供应商"，下一次保存就会把用户配置覆盖成空。
    const legacy = ["apiProviders", "defaultProviders", "apiKeys"].filter((key) => key in em);
    if (legacy.length) throw new Error(`配置文件仍是 0.28 之前的扁平结构（${legacy.join("、")}），本版本不再迁移；请先用 0.28 及以上版本打开一次，或备份后删除这些字段`);

    const schema = getPath(em, EM_PATH.migrationSchemaVersion);
    if (schema !== undefined && schema !== EM_SCHEMA_VERSION) throw new Error("此配置来自更新版本的 EM，请使用对应版本打开");
    // native 版本标记已无人写入（0.28 迁移退役），这里只防"更早版本的库还带着它"；
    // 真正还在起作用的判断是 store.ts 里"原生视图是否已注册"，那段用来保护启动早期
    // 不把 apiProviders 等投影字段抹掉。
    const native = getPath(em, EM_PATH.migrationNativeVersion) ?? em.nativeConfigVersion;
    if (native !== undefined && native !== 1) throw new Error("此配置来自更新版本的 EM，请使用对应版本打开");
  }

  /**
   * 已知供应商（三处声明里出现过的）名下所有模型 id 的并集：内置静态目录 + models.json 自添加
   * + `models-store.json` 的动态目录。
   *
   * 为什么用并集而不是「当前供应商目录」：2026-10-29 起会话缓存只记模型名、供应商恒为全局
   * current。若按当前供应商判断，用户切到 A 家启动一次就会把 B 家会话的选择清掉，切回 B 家
   * 也恢复不了（此前是能恢复的）。并集只清「谁都不认这个名字」的条目。
   */
  private knownModelIds(known: ReadonlySet<string>, models: JsonObject): Set<string> {
    const ids = new Set<string>();
    for (const id of known) {
      for (const modelId of getProviderStaticModels(id).keys()) ids.add(modelId);
      const declared = models.providers?.[id]?.models;
      if (Array.isArray(declared)) for (const model of declared as JsonObject[]) {
        if (typeof model?.id === "string" && model.id) ids.add(model.id);
      }
    }
    // 从 API 刷出来的目录只落在 models-store.json 里（opencode 网关那类供应商的模型全在这里）。
    try {
      const store = readText(path.join(this.storage.agentDir, "models-store.json"));
      const parsed = store ? JSON.parse(store) as Record<string, { models?: JsonObject[] }> : {};
      for (const [provider, entry] of Object.entries(parsed)) {
        if (!known.has(provider) || !Array.isArray(entry?.models)) continue;
        for (const model of entry.models) if (typeof model?.id === "string" && model.id) ids.add(model.id);
      }
    } catch { /* 目录缓存损坏时只按静态与声明判断：宁可少清，不可误清 */ }
    return ids;
  }

  /**
   * 把会话缓存里「解析不出来」的模型绑定清掉。
   *
   * 切换供应商时固定当时的默认模型。其他保存只清理悬挂引用：
   * - 缓存里有 `provider`（旧格式）且该供应商已不存在 → 清 `provider` 与 `model`；
   * - 缓存里只有 `model`（现格式，供应商恒为全局 current）→ 该模型名在所有已知供应商名下都
   *   不存在时清掉。只剩一个谁都不认的名字，恢复会话时 `setModel` 必然失败。
   *
   * 返回改动（文件 → 新内容），由调用方并入自己的事务；无改动即空 Map。会顺带把 `originals`
   * 补上这些文件的原文（commit 需要它才能做外部修改检测与备份）。
   */
  private pruneSessionCacheRefs(
    models: JsonObject, auth: JsonObject, preferences: JsonObject, originals: Map<string, string | null>,
    resetModel?: string,
  ): Map<string, JsonObject> {
    const changes = new Map<string, JsonObject>();
    const known = new Set([...Object.keys(models.providers ?? {}), ...Object.keys(auth), ...Object.keys(preferences)]);
    if (!known.size) return changes;
    const knownModels = this.knownModelIds(known, models);
    const dir = path.join(this.storage.dataDir, "session-cache");
    if (!fs.existsSync(dir)) return changes;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
      const file = path.join(dir, entry.name);
      const before = readText(file);
      let cache: JsonObject;
      try { cache = this.storage.read(file); } catch { continue; }   // 已损坏的缓存不碰
      const next: JsonObject = { ...cache };
      if (resetModel) {
        if (cache.model === resetModel && cache.provider === undefined) continue;
        delete next.provider;
        next.model = resetModel;
      } else if (typeof cache.provider === "string") {
        if (known.has(cache.provider)) continue;
        delete next.provider;
        delete next.model;   // 模型名脱离供应商就没有意义了（同名模型可能属于别的供应商）
      } else {
        const model = typeof cache.model === "string" ? cache.model.trim() : "";
        // knownModels 为空 = 所有供应商都没声明出模型，无法判断存在性，不能清
        if (!model || !knownModels.size || knownModels.has(model)) continue;
        delete next.model;
      }
      originals.set(file, before);
      changes.set(file, next);
    }
    return changes;
  }

  /** 启动兜底：清存量悬挂引用。无悬挂时**不写盘、不产生备份**。 */
  private async pruneDanglingSessionRefs(): Promise<void> {
    const originals = this.originals();
    const em = this.storage.read(this.files.em);
    const changes = this.pruneSessionCacheRefs(
      this.storage.read(this.files.models), this.storage.read(this.files.auth),
      (getPath(em, EM_PATH.providerPreferences) ?? {}) as JsonObject, originals,
    );
    if (!changes.size) return;
    const backup = await this.storage.commit(changes, "session-cache-prune", originals);
    console.info(`[config] 清理了 ${changes.size} 个指向已删除供应商的会话缓存（备份：${backup}）`);
  }

  resolveProviderId(id: string): string {
    const legacy = getPath(this.storage.read(this.files.em), EM_PATH.providerLegacyIds) as Record<string, string> | undefined;
    return legacy?.[id] ?? id;
  }

  providersForCopy() {
    const { current, configs } = this.view().apiProviders;
    const providers = this.storage.read(this.files.models).providers ?? {};
    const auth = this.storage.read(this.files.auth);
    return {
      defaultProvider: current,
      providers: Object.values(configs).filter(({ id }) => Object.hasOwn(providers, id) || auth[id]?.type === "api_key")
        .map(({ id, name, model }) => ({ id, name, model })),
    };
  }

  providerCopy(providerId?: string) {
    this.storage.assertReady();
    const available = this.providersForCopy();
    const id = providerId ?? available.defaultProvider;
    const selected = available.providers.find(provider => provider.id === id);
    if (!id || !selected) throw new Error("请选择要导入的本机供应商。");
    const sourceProviders = this.storage.read(this.files.models).providers ?? {};
    const sourceAuth = this.storage.read(this.files.auth);
    const provider = Object.hasOwn(sourceProviders, id) ? sourceProviders[id] as JsonObject : undefined;
    const credential = Object.hasOwn(sourceAuth, id) ? sourceAuth[id] : undefined;
    const apiKey = credential?.type === "api_key" && typeof credential.key === "string" ? credential.key : undefined;
    return { id, provider, apiKey, model: selected.model };
  }

  async applyProviderCopy({ id, provider, apiKey, model }: ReturnType<NativeConfig["providerCopy"]>) {
    return this.serial(async () => {
      await this.refresh();
      const before = this.originals();
      const previous = this.view().apiProviders;
      if (Object.hasOwn(previous.configs, id) || Object.hasOwn(this.storage.read(this.files.auth), id)) throw new Error("该供应商已存在，未覆盖。");
      const models = this.storage.read(this.files.models);
      const key = apiKey ?? provider?.apiKey;
      if (provider?.baseUrl && key && Object.values(previous.configs).some(row =>
        row.apiKey === key && row.model === model && row.apiType === provider.api &&
        endpointAddress(row.baseUrl) === endpointAddress(provider.baseUrl)))
        throw new Error("该供应商已存在，未重复导入。");
      if (provider) models.providers = { ...models.providers, [id]: provider };
      let auth = this.storage.read(this.files.auth);
      if (apiKey !== undefined) auth = { ...auth, [id]: { type: "api_key", key: apiKey } };
      const settings = this.storage.read(this.files.settings);
      const em = this.storage.read(this.files.em);
      const prefs = getPath(em, EM_PATH.providerPreferences) ?? {};
      setPath(em, EM_PATH.providerPreferences, { ...prefs, [id]: { createdAt: Date.now(), lastModel: model } });
      // Keep Pi's initial-model fallback from activating the first imported provider.
      if (!previous.current) em.miboAwaitingProvider = true;
      else if (settings.defaultProvider !== previous.current) {
        settings.defaultProvider = previous.current;
        settings.defaultModel = previous.configs[previous.current].model;
      }
      await this.storage.validateModels(models);
      await this.storage.commit(new Map([[this.files.models, models], [this.files.auth, auth], [this.files.settings, settings], [this.files.em, em]]), "provider-copy", before);
      await this.refresh();
      return { provider: id, copiedApiKey: apiKey !== undefined };
    });
  }
  async importPi(sourceDir:string,apply=false,probe=false,choices:PiChoices={},revision?:string,control:ImportControl={}) {
    if(probe)return probePiImport(sourceDir);
    return this.serial(async()=>{
      await this.refresh();
      const plan=await buildPiImport(this,sourceDir,choices,control);
      if(!apply)return plan.summary;
      if(revision!==undefined&&revision!==plan.summary.revision)throw Error("来源或本地配置已变化，请重新预览后确认。");
      if(!plan.summary.found)return plan.summary;
      await plan.apply();
      try{
        const runtime=await this.refresh();
        const active=this.getDefaultModel();
        if(active)plan.summary.activeModel=active.provider+"/"+active.id;
        const selected=plan.entries.find(e=>e.group==="preference"&&e.label==="defaultModel"&&e.action!=="skip");
        if(selected && selected.note!==active?.provider+" / "+active?.id)plan.warnings.push("默认模型已保存，但运行时没有选中该模型。");
        for(const item of plan.entries){
          if(item.group!=="provider"||item.action==="skip")continue;
          const id=item.action==="copy"?item.target!:item.label;
          if(!runtime.hasConfiguredAuth(id))plan.warnings.push(id+" · 凭据尚不可用");
        }
      }catch{plan.warnings.push("文件已保存，但模型运行时刷新失败，请检查供应商设置。")}
      return plan.summary;
    });
  }
  async setNativeAi(value: unknown, assertIdle?: () => void): Promise<void> {
    const edit = value && typeof value === "object" && "changes" in value ? value as NativeAiEdit : undefined;
    return this.serial(async () => {
      await this.refresh();
      const em = this.storage.read(this.files.em);
      const previous = parseNativeAiSettings(getPath(em, EM_PATH.capabilityNativeAi));
      const config = edit ? mergeNativeAiEdit(previous, edit) : parseNativeAiSettings(value);
      // Compare credentials only on the host. A masked client cannot distinguish two accounts.
      if (edit?.importedId) {
        const prompt = edit.changes.imagePrompts && config.imagePrompts?.find(p => p.id === edit.importedId);
        if (prompt && previous.imagePrompts?.some(p => sameImagePrompt(p, prompt)))
          throw new Error("该提示词已存在，未重复导入。");
        const item = edit.changes.customImages && config.customImages?.find(e => e.id === edit.importedId);
        if (item && this.imageEndpoints(previous.customImages).some(old => old.id === item.id ||
          (old.protocol === item.protocol && old.model === item.model && old.apiKey === item.apiKey &&
           endpointAddress(old.baseUrl) === endpointAddress(item.baseUrl) &&
           old.path === item.path && old.body === item.body && old.imagePath === item.imagePath &&
           old.auth === item.auth && old.headerName === item.headerName && old.customModel === item.customModel)))
          throw new Error("该生图供应商已存在，未重复导入。");
      }
      // 先按**新配置**注册端点：refresh 注册的是磁盘上的旧配置，新增端点后立刻选它会被判「不可用」。
      // 但这次同步发生在落盘之前，任何失败都必须回滚：runtime 残留的未落盘状态不会被
      // getRuntime 的 fingerprint 短路纠正（磁盘没变就不会重跑 refresh），会一直泄漏到下次保存。
      syncCustomImageProviders(this.runtime!, this.imageEndpoints(config.customImages));
      try {
        if (config.imageEnabled !== false && config.imageModel) {
          const { provider, model } = config.imageModel;
          if (!this.runtime!.getModelOfType("image", provider, model)) {
            // A retired default must not lock the user out of the provider editor.
            // Never silently substitute a different paid model.
            if (!same(previous.imageModel, config.imageModel)) throw new Error("Image model is unavailable");
            config.imageEnabled = true;
            delete config.imageModel;
          }
        }
        // An unrelated, retired routing model must not prevent disabling image generation.
        const routingChanged = !same(previous.autoRouting, config.autoRouting);
        if (config.autoRouting && (!edit || routingChanged)) for (const ref of [config.autoRouting.planning, config.autoRouting.execution]) {
          if (!this.runtime!.getPhysicalModel(ref.provider, ref.model)) throw new Error("Routing model is unavailable");
        }
        if (config.autoRouting && (!edit || routingChanged) && this.runtime!.getPhysicalModel(config.autoRouting.planning.provider, AUTO_MODEL_ID)) throw new Error("The automatic model ID conflicts with a physical model");
        if (routingChanged) {
          assertIdle?.();
          if (hasBusyRoutingSession(this.runtime!)) throw new Error("Wait until the automatic-model run finishes before changing routing");
        }
      } catch (error) {
        syncCustomImageProviders(this.runtime!, this.imageEndpoints(previous.customImages));
        throw error;
      }
      const originals = this.originals();
      setPath(em, EM_PATH.capabilityNativeAi, config);
      try {
        await this.storage.commit(new Map([[this.files.em, em]]), "native-ai", originals, undefined, () => configureAutoModelRouting(this.runtime!, config));
      } catch (error) {
        syncCustomImageProviders(this.runtime!, this.imageEndpoints(previous.customImages));
        configureAutoModelRouting(this.runtime!, previous);
        throw error;
      }
      await this.refresh();
    });
  }

  async setThinkingLevel(level: string): Promise<void> {
    return this.serial(async () => {
      if (!(THINKING_ORDER as readonly string[]).includes(level)) throw new Error("无效的思考等级");
      const before = this.originals();
      const settings = this.storage.read(this.files.settings);
      settings.defaultThinkingLevel = level;
      validateDefaults(settings);
      await this.storage.commit(new Map([[this.files.settings, settings]]), "settings", before);
      await this.refresh();
    });
  }
  async setDefaultModel(modelId: string): Promise<void> {
    return this.serial(async () => {
      await this.refresh();
      const before = this.originals();
      const settings = this.storage.read(this.files.settings);
      const providerId = settings.defaultProvider ?? this.initialModel?.provider;
      if (!providerId || !this.runtime!.getModel(providerId, modelId)) {
        throw new Error(`默认供应商中不存在模型：${modelId}`);
      }
      settings.defaultProvider = providerId;
      settings.defaultModel = modelId;
      validateDefaults(settings);
      await this.storage.commit(new Map([[this.files.settings, settings]]), "settings", before);
      await this.refresh();
    });
  }
  async saveProviders(data: ApiProvidersData, explicitActivation = false): Promise<void> {
    return this.serial(async () => {
      const runtime = await this.refresh();
      const before = this.view().apiProviders;
      if (!data.revision || data.revision !== before.revision) throw new Error("供应商配置已更新，请重新打开设置后保存");
      // 「启用」只是切换已保存的供应商，不是编辑配置。先验证 SDK 能精确
      // 解析目标，再进入原有事务；启动/恢复、增删改仍保留 SDK 的回落机制。
      if (explicitActivation) {
        const provider = data.current && before.configs[data.current];
        if (!provider) throw new Error("默认供应商不存在");
        if (!same(data.configs, before.configs)) throw new Error("供应商配置已更新，请重新打开设置后保存");
        const sdk = await getPiConfigSdk();
        const { model } = await sdk.findInitialModel({
          scopedModels: [], isContinuing: false,
          defaultProvider: provider.id, defaultModelId: provider.model, modelRuntime: runtime,
        });
        if (model?.provider !== provider.id || model.id !== provider.model) {
          throw new Error("无法启用该供应商：请检查凭据及默认模型配置");
        }
      }
      const originals = this.originals();
      const models = this.storage.read(this.files.models);
      models.providers ??= {};
      const auth = this.storage.read(this.files.auth);
      const settings = this.storage.read(this.files.settings);
      const em = this.storage.read(this.files.em);
      if (getPath(em, EM_PATH.providerPreferences) === undefined) setPath(em, EM_PATH.providerPreferences, {});
      const preferences = getPath(em, EM_PATH.providerPreferences) as JsonObject;
      const seen = new Set<string>();
      for (const [id, cfg] of Object.entries(data.configs)) {
        if (!id || id !== cfg.id || nativeProviderId(cfg) !== id || seen.has(id)) throw new Error("每个供应商只能保存一份配置");
        seen.add(id);
        const previous = before.configs[id];
        if (same(previous, cfg)) continue;
        if (previous && cfg.nativeRevision && cfg.nativeRevision !== previous.nativeRevision) throw new Error("此供应商在编辑期间已更新，请重新打开编辑窗口");
        // 新建必填凭据：界面层已拦（ProviderSettings 仅在新增时要求 API Key），这里是绕过界面时的兜底。
        // 编辑态凭据可能只在 auth.json，不拦——空 apiKey 也不会抹掉已有凭据（只在非空时才写 auth）。
        if (!previous && cfg.authType !== "oauth" && !cfg.apiKey?.trim() && auth[id]?.type !== "api_key") {
          throw new Error(`新建供应商「${cfg.name || id}」缺少 API Key`);
        }
        const raw: JsonObject = { ...(models.providers[id] ?? {}) };
        for (const [ui, native] of [["name", "name"], ["baseUrl", "baseUrl"], ["apiType", "api"]] as const) {
          if (!same(cfg[ui], previous?.[ui])) {
            if (cfg[ui]) raw[native] = cfg[ui]; else delete raw[native];
          }
        }
        if (!same(cfg.extraModels, previous?.extraModels)) {
          const otherTypes = (raw.models ?? []).filter((m: JsonObject) => !chatEntry(m));
          const existing = new Map<string, JsonObject>((raw.models ?? []).filter(chatEntry).map((m: JsonObject) => [m.id, m]));
          const prior = new Map(normalizeExtraModels(previous?.extraModels).map(e => [e.id, e.entry]));
          const next = normalizeExtraModels(cfg.extraModels).map(e => {
            const model: JsonObject = { ...(existing.get(e.id) ?? {}), id: e.id };
            for (const field of PARAM_FIELDS) {
              const value = field === "name" ? e.name : (e.entry as any)?.[field];
              if (!same(value, (prior.get(e.id) as any)?.[field])) {
                if (value === undefined) delete model[field]; else model[field] = value;
              }
            }
            return model;
          });
          if (next.length || otherTypes.length) raw.models = [...next, ...otherTypes]; else delete raw.models;
        }
        // Only stock Codex GPT window options are editable. Preserve every other Pi override.
        if (this.store.useMintModelDefaults && id === "openai-codex" && cfg.modelOverrides !== undefined) {
          const overrides = { ...raw.modelOverrides };
          const custom = new Set(normalizeExtraModels(cfg.extraModels).map(m => m.id));
          for (const [modelId, params] of Object.entries(cfg.modelOverrides)) {
            if (custom.has(modelId)) continue;
            const value = params.contextWindow;
            if (value === undefined || value === overrides[modelId]?.contextWindow) continue;
            const choices = codexContextWindows(id, modelId, getProviderStaticModels(id).get(modelId)?.contextWindow);
            if (!choices.length) continue;
            if (!choices.includes(value)) throw new Error(`Codex 上下文窗口仅支持 ${choices.map(window => `${window / 1000}K`).join("、")}`);
            const [sdkDefault] = choices;
            const next = { ...overrides[modelId] };
            if (value === sdkDefault) delete next.contextWindow;
            else next.contextWindow = value;
            if (Object.keys(next).length) overrides[modelId] = next;
            else delete overrides[modelId];
          }
          if (Object.keys(overrides).length) raw.modelOverrides = overrides;
          else delete raw.modelOverrides;
        }
        ensureNativeProvider(raw);
        models.providers[id] = raw;
        if (cfg.authType !== "oauth" && cfg.apiKey !== previous?.apiKey) {
          if (cfg.apiKey) auth[id] = { type: "api_key", key: cfg.apiKey };
          else if (auth[id]?.type === "api_key") delete auth[id];
          // An edited key moves to auth.json; remove the competing original key.
          delete raw.apiKey;
        }
        preferences[id] = { ...preferences[id], createdAt: cfg.createdAt, lastModel: cfg.model };
      }
      for (const id of Object.keys(before.configs)) if (!data.configs[id]) {
        delete models.providers[id]; delete auth[id]; delete preferences[id];
      }
      if (data.current || !seen.size) delete em.miboAwaitingProvider;
      if (data.current && (explicitActivation || data.current !== before.current || data.configs[data.current]?.model !== before.configs[data.current]?.model)) {
        const current = data.configs[data.current];
        if (!current) throw new Error("默认供应商不存在");
        settings.defaultProvider = data.current;
        settings.defaultModel = current.model;
      } else if (!data.current) { delete settings.defaultProvider; delete settings.defaultModel; }
      validateDefaults(settings);
      await this.storage.validateModels(models);
      const values = new Map<string, JsonObject>([
        [this.files.models, models], [this.files.auth, auth], [this.files.settings, settings], [this.files.em, em],
      ]);
      // 删供应商的**源头清理**：会话缓存里指向它的绑定要一起清掉，否则那些会话今后每次打开
      // 都会走「模型不可用 → 回落全局默认」（见 pruneSessionCacheRefs）。并入同一事务 →
      // 与供应商删除同生共死，不会出现「配置删了、缓存没清」的半截状态。
      const resetModel = data.current && data.current !== before.current ? settings.defaultModel : undefined;
      for (const [file, value] of this.pruneSessionCacheRefs(models, auth, preferences, originals, resetModel)) values.set(file, value);
      await this.storage.commit(values, "provider-edit", originals);
      await this.refresh();
    });
  }
}
