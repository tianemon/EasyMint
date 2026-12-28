/** Integration tests against the installed SDK, with explicit temporary paths. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Store } from "./store";
import { getNativeConfig, NativeConfig } from "./native-config";
import { NativeConfigStorage, atomicWrite, encode } from "./native-config-storage";
import { trackRoutingSession } from "./auto-model-routing";

vi.mock("electron", () => ({ app: { isPackaged: false, getPath: () => os.tmpdir() } }));
const dirs: string[] = [];
const read = (file: string) => JSON.parse(fs.readFileSync(file, "utf8"));
function fixture(em: Record<string, any> = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "em-native-config-")); dirs.push(dir);
  const store = new Store(dir);
  atomicWrite(path.join(dir, "em-settings.json"), encode(em));
  return { dir, store, file: (name: string) => path.join(dir, "agent", `${name}.json`) };
}
/** 夹具：用现行 API 写入供应商（不再依赖旧配置迁移）。 */
async function seeded(em: Record<string, any> = {}) {
  const { apiProviders, ...rest } = em;
  const base = fixture(rest);
  if (apiProviders) {
    const repo = await NativeConfig.create(base.store);
    await repo.saveProviders({ ...repo.view().apiProviders, ...apiProviders });
  }
  return base;
}
const custom = {
  id: "custom-local", presetId: "custom", name: "Local", apiKey: "test-key", createdAt: 1,
  baseUrl: "http://localhost:1234/v1", apiType: "openai-completions", model: "test-model",
  models: ["test-model"], extraModels: [{ id: "test-model", name: "Test", contextWindow: 100000, maxTokens: 8000 }],
};
afterEach(() => { vi.restoreAllMocks(); for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true }); });

describe("pi-native configuration", () => {
  it("round trips a Codex context budget through Pi without changing auth or other overrides", async () => {
    const { store, file } = fixture();
    const id = "openai-codex", model = "gpt-6.3-astra";
    const credentials = { [id]: { type: "oauth", access: "fixture", refresh: "fixture", expires: Date.now() + 60000 } };
    atomicWrite(file("auth"), encode(credentials));
    const original = { [model]: { maxTokens: 12345 }, "gpt-6-astra": { contextWindow: 150000 } };
    atomicWrite(file("models"), encode({ providers: { [id]: { modelOverrides: original } } }));
    let repo = await NativeConfig.create(store);
    const get = async () => (await repo.getRuntime()).getModels(id).find(m => m.id === model)!;
    const baseline = await get();
    expect(baseline.contextWindow).toBe(272000);
    expect(baseline.maxTokens).toBe(12345);
    const change = (value?: number) => {
      const data = repo.view().apiProviders;
      const cfg = data.configs[id]!;
      cfg.modelOverrides = { ...cfg.modelOverrides, [model]: { contextWindow: value } };
      return repo.saveProviders(data);
    };
    await change(872000);
    expect(await get()).toMatchObject({ contextWindow: 872000, maxTokens: 12345 });
    const { getSettingsManager, getPiModels } = await import("./pi-init");
    expect((await getPiModels(id, store)).find(m => m.id === model)).toMatchObject({contextWindow:872000, defaultContextWindow:272000});
    const { shouldCompact } = await import("@earendil-works/pi-coding-agent");
    const settings = await getSettingsManager(path.dirname(file("models")), path.dirname(file("models")));
    const effective = await get();
    const compaction = settings.getCompactionSettings(effective);
    expect(compaction).toEqual({ enabled: true, reserveTokens: 16384, keepRecentTokens: 20000 });
    expect(settings.getCompactionSettings({provider:"openai", id:model}).reserveTokens).toBe(16384);
    expect(shouldCompact(855616, effective.contextWindow, compaction)).toBe(false);
    expect(shouldCompact(855617, effective.contextWindow, compaction)).toBe(true);
    repo = await NativeConfig.create(store);
    expect((await get()).contextWindow).toBe(872000);
    for (const bad of [0, 4096, 828400, 5000.5, Number.MAX_SAFE_INTEGER + 1]) await expect(change(bad)).rejects.toThrow("上下文窗口");
    expect((await get()).contextWindow).toBe(872000);
    await change(272000);
    expect((await get()).contextWindow).toBe(baseline.contextWindow);
    expect(read(file("models")).providers[id].modelOverrides).toEqual(original);
    expect(read(file("auth"))).toEqual(credentials);
  }, 60000);

  it("restores an OAuth-only provider after removing its last window override", async () => {
    const { store, file } = fixture();
    const id = "openai-codex", model = "gpt-6.3-astra";
    atomicWrite(file("auth"), encode({ [id]: { type: "oauth", access: "fixture", refresh: "fixture", expires: Date.now() + 60000 } }));
    const repo = await NativeConfig.create(store);
    const get = async () => (await repo.getRuntime()).getModel(id, model)!.contextWindow;
    const baseline = await get();
    expect(baseline).toBe(272000);
    for (const value of [500000, 872000, 272000]) {
      const data = repo.view().apiProviders;
      data.configs[id]!.modelOverrides = { [model]: { contextWindow: value } };
      await repo.saveProviders(data);
      expect(await get()).toBe(value);
    }
    expect(read(file("models")).providers[id].modelOverrides).toBeUndefined();
  }, 60000);

  it("round-trips 872K for every built-in Codex GPT, including the 500K defaults", async () => {
    const { store, file } = fixture();
    const id = "openai-codex";
    atomicWrite(file("auth"), encode({ [id]: { type: "oauth", access: "fixture", refresh: "fixture", expires: Date.now() + 60000 } }));
    const repo = await NativeConfig.create(store);
    const { getPiModels } = await import("./pi-init");
    const builtins = async () => (await getPiModels(id, store)).filter(m => m.id.startsWith("gpt-") && m.defaultContextWindow !== undefined);
    const original = await builtins();
    expect(original).toHaveLength(11);
    expect(original.find(m => m.id === "gpt-6.2-sol")?.contextWindow).toBe(500000);
    const save = (windows: Array<[string,number]>) => {
      const data = repo.view().apiProviders;
      data.configs[id]!.modelOverrides = Object.fromEntries(windows.map(([model, contextWindow]) => [model, {contextWindow}]));
      return repo.saveProviders(data);
    };
    await save(original.map(m => [m.id,872000]));
    expect(await builtins()).toEqual(original.map(m => ({ ...m, contextWindow:872000 })));
    await expect(save([["gpt-6.2-sol",272000]])).rejects.toThrow("500K、872K");
    await save(original.map(m => [m.id,m.defaultContextWindow!]));
    expect(await builtins()).toEqual(original);
    expect(read(file("models")).providers[id].modelOverrides).toBeUndefined();
  }, 60000);

  it("copies a chosen supplier into MiBo without sharing the development credentials or models", async () => {
    const { dir, store, file } = await seeded({ apiProviders: { current: custom.id, configs: { [custom.id]: custom } } });
    const source = await getNativeConfig(store);
    const bot = await getNativeConfig(new Store(dir, path.join(dir, "mintbot")));
    expect(bot.providersForCopy().providers).toEqual([]);
    expect(source.providersForCopy()).toEqual({
      defaultProvider: custom.id, providers: [{ id: custom.id, name: custom.name, model: custom.model }],
    });

    expect(await bot.applyProviderCopy(source.providerCopy())).toEqual({ provider: custom.id, copiedApiKey: true });
    expect(bot.files.auth).toBe(path.join(dir, "mintbot", "agent", "auth.json"));
    expect(read(bot.files.auth)).toEqual(read(file("auth")));
    expect(read(bot.files.models)).toEqual(read(file("models")));
    expect(bot.view().apiProviders.current).toBeNull();
    expect(bot.getDefaultModel()).toBeNull();
    await expect(bot.applyProviderCopy(source.providerCopy())).rejects.toThrow("已存在");
    const duplicate = source.providerCopy();
    await expect(bot.applyProviderCopy({...duplicate,id:"custom-alias",provider:{...duplicate.provider,baseUrl:custom.baseUrl+"/"}})).rejects.toThrow("已存在");
    expect(Object.keys(bot.view().apiProviders.configs)).toEqual([custom.id]);
    await bot.saveProviders({...bot.view().apiProviders, current:custom.id});
    expect(bot.getDefaultModel()?.provider).toBe(custom.id);
    await bot.applyProviderCopy({id:"openai",apiKey:"test-fixture",model:"gpt-4o",provider:undefined});
    expect(bot.view().apiProviders.current).toBe(custom.id);
    expect(bot.getDefaultModel()?.provider).toBe(custom.id);

    atomicWrite(file("auth"), encode({ [custom.id]: { type: "api_key", key: "updated-development-key" } }));
    expect(read(bot.files.auth)[custom.id].key).toBe("test-key");
    expect(bot.getDefaultModel()?.id).toBe(custom.model);
  },60000);

  it("keeps the model route fingerprint stable across OAuth token refreshes", async () => {
    const { store, file } = fixture();
    const config = await NativeConfig.create(store);
    const credentials = (access: string) => ({ "openai-codex": { type: "oauth", access, refresh: "fixture" } });
    atomicWrite(file("auth"), encode(credentials("initial")));
    const before = config.modelConfigRevision();
    const routing = config.modelConfigRevision(false);
    atomicWrite(file("auth"), encode(credentials("rotated")));
    expect(config.modelConfigRevision()).not.toBe(before);
    expect(config.modelConfigRevision(false)).toBe(routing);
    atomicWrite(file("settings"), encode({ defaultProvider: "other", defaultModel: "other" }));
    expect(config.modelConfigRevision(false)).not.toBe(routing);
  });
  it("resets dormant sessions on every provider switch but leaves them alone on default edits", async () => {
    const second = { ...custom, id: "custom-two", name: "Two", model: "second",
      models: ["test-model", "second"], extraModels: [...custom.extraModels, { ...custom.extraModels[0], id: "second" }] };
    const { dir, store } = await seeded({apiProviders:{current:custom.id,configs:{[custom.id]:custom,[second.id]:second}}});
    const repo = await NativeConfig.create(store);
    const cache = path.join(dir, "session-cache");
    fs.mkdirSync(cache, { recursive: true });
    const file = path.join(cache, "dormant.json");
    atomicWrite(file, encode({model:"test-model", permissionMode:"readonly", thinkingLevel:"high"}));
    const select = (current: string) => repo.saveProviders({...repo.view().apiProviders, current});
    await select(second.id);
    expect(read(file)).toEqual({model:"second", permissionMode:"readonly", thinkingLevel:"high"});
    await repo.setDefaultModel("test-model");
    expect(read(file).model).toBe("second");
    await select(custom.id);
    expect(read(file).model).toBe("test-model");
  }, 60000);

  it("switches the real SDK default provider and endpoint even when model ids are identical", async () => {
    const provider = (id: string, port: number) => ({ ...custom, id, name:id, model:"shared",models:["shared"],baseUrl:`http://127.0.0.1:${port}/v1`,extraModels:[{...custom.extraModels[0],id:"shared"}] });
    const one=provider("custom-switch-a",11111),two=provider("custom-switch-b",22222);
    const {store,file}=await seeded({apiProviders:{current:one.id,configs:{[one.id]:one,[two.id]:two}}});
    const repo=await NativeConfig.create(store);await repo.getRuntime();
    expect(repo.getDefaultModel()?.provider).toBe(one.id);
    expect(repo.getDefaultModel()?.baseUrl).toBe(one.baseUrl);
    const providers=repo.view().apiProviders;providers.current=two.id;
    await repo.saveProviders(providers, true);
    expect(repo.view().apiProviders.current).toBe(two.id);
    expect(repo.getDefaultModel()?.provider).toBe(two.id);
    expect(repo.getDefaultModel()?.id).toBe("shared");
    expect(repo.getDefaultModel()?.baseUrl).toBe(two.baseUrl);
    expect(read(file("settings"))).toMatchObject({defaultProvider:two.id,defaultModel:"shared"});
  },60000);




  it.each(["missing-model", "missing-auth"])("rejects explicit activation of an old provider with %s without changing settings or sessions", async (failure) => {
    const { dir, store, file } = fixture();
    const target = custom.id;
    atomicWrite(file("models"), encode({providers: {
      [target]: {api:custom.apiType, baseUrl:custom.baseUrl, models:[{id:custom.model, contextWindow:100000, maxTokens:8000}]},
    }}));
    atomicWrite(file("auth"), encode({
      openai:{type:"api_key",key:"fixture"},
      ...(failure === "missing-model" ? {[target]:{type:"api_key",key:"fixture"}} : {}),
    }));
    // Reproduce the old saved default pointing at an unavailable local model/provider.
    atomicWrite(file("settings"), encode({defaultProvider:target,defaultModel:failure === "missing-model" ? "retired-model" : custom.model}));
    const repo = await NativeConfig.create(store);
    await repo.getRuntime();
    expect(repo.getDefaultModel()?.provider).toBe("openai");
    const data = repo.view().apiProviders;
    expect(data.current).toBe("openai");
    expect(data.configs[target]?.model).toBe(failure === "missing-model" ? "retired-model" : custom.model);
    const cache = path.join(dir,"session-cache");
    fs.mkdirSync(cache,{recursive:true});
    const session = path.join(cache,"dormant.json");
    atomicWrite(session,encode({model:repo.getDefaultModel()!.id,permissionMode:"readonly",thinkingLevel:"high"}));
    const paths = [...Object.values(repo.files),session];
    const snapshot = () => paths.map(p => fs.existsSync(p) ? fs.readFileSync(p,"utf8") : null);
    const original = snapshot();
    await expect(repo.saveProviders({...data,current:target},true)).rejects.toThrow("无法启用该供应商");
    expect(snapshot()).toEqual(original);
    expect(repo.view().apiProviders.current).toBe("openai");
    expect(repo.getDefaultModel()?.provider).toBe("openai");

    // Repair the old configuration through normal editing, then the same ID can be activated.
    const current = repo.view().apiProviders;
    current.configs[target] = {...current.configs[target]!,model:custom.model,apiKey:"fixture"};
    await repo.saveProviders(current);
    expect(repo.view().apiProviders.configs[target]?.model).toBe(custom.model);
    // Restoring credentials may automatically restore the previously saved default.
    // Explicitly switch away and back to also exercise the real session reset path.
    await repo.saveProviders({...repo.view().apiProviders,current:"openai"},true);
    await repo.saveProviders({...repo.view().apiProviders,current:target},true);
    expect(repo.getDefaultModel()?.provider).toBe(target);
    expect(repo.getDefaultModel()?.id).toBe(custom.model);
    expect(read(session).model).toBe(custom.model);
  },60000);

  it("explicit activation preserves the built-in and OAuth provider paths", async () => {
    const {store,file} = fixture();
    atomicWrite(file("auth"),encode({
      openai:{type:"api_key",key:"fixture"},
      deepseek:{type:"api_key",key:"fixture"},
      "openai-codex":{type:"oauth",access:"fixture",refresh:"fixture",expires:Date.now()+60000},
    }));
    const repo = await NativeConfig.create(store);
    await repo.getRuntime();
    for (const target of ["deepseek","openai-codex","openai"]) {
      const data = repo.view().apiProviders;
      expect(data.configs[target]?.model).toBeTruthy();
      await repo.saveProviders({...data,current:target},true);
      expect(repo.getDefaultModel()?.provider).toBe(target);
      expect(repo.getDefaultModel()?.id).toBe(data.configs[target]!.model);
      expect(read(file("settings"))).toMatchObject({defaultProvider:target,defaultModel:data.configs[target]!.model});
    }
  },60000);

  it("persists native AI routing without copying virtual models into models.json", async () => {
    const { store, file } = fixture();
    atomicWrite(file("models"), encode({ providers: { local: {
      api: "openai-completions", baseUrl: "http://example.invalid", apiKey: "fixture",
      models: [{ id: "strong", contextWindow: 10000, maxTokens: 2000 }, { id: "fast", contextWindow: 10000, maxTokens: 2000 }],
    } } }));
    const repo = await NativeConfig.create(store);
    const config = { autoRouting: { planning: { provider: "local", model: "strong" }, execution: { provider: "local", model: "fast" } } };
    await repo.setNativeAi(config);
    expect(store.getSettings().nativeAi).toEqual(config);
    expect((await repo.getRuntime()).getModel("local", "easymint-auto")?.api).toBe("pi-virtual");
    expect(read(file("models")).providers.local.models.map((model: { id: string }) => model.id)).toEqual(["strong", "fast"]);
    const reopened = await NativeConfig.create(new Store(store.getDataDir()));
    const runtime = await reopened.getRuntime();
    expect(runtime.getModel("local", "easymint-auto")).toBeDefined();
    const release = trackRoutingSession(runtime, { model: runtime.getModel("local", "easymint-auto"), isIdle: false });
    await expect(reopened.setNativeAi({})).rejects.toThrow("run finishes");
    expect(store.getSettings().nativeAi).toEqual(config);
    release();
    await reopened.setNativeAi({});
    expect((await reopened.getRuntime()).getModel("local", "easymint-auto")).toBeUndefined();
  });
  it("新增生图端点时可以同时选中它（校验必须看得见尚未落盘的端点）", async () => {
    const { store } = fixture();
    const repo = await NativeConfig.create(store);
    const endpoint = { id: "em-image-t1", name: "gpt-image-2", protocol: "openai", baseUrl: "https://example.invalid/v1", model: "gpt-image-2", apiKey: "sk-test" };
    await repo.setNativeAi({ customImages: [endpoint], imageModel: { provider: endpoint.id, model: endpoint.model } });
    expect(store.getSettings().nativeAi?.imageModel).toEqual({ provider: endpoint.id, model: endpoint.model });
    expect((await repo.getRuntime()).getModelOfType("image", endpoint.id, endpoint.model)).toBeDefined();
  });

  it("保存被校验拒绝时回滚按新配置注册的端点（runtime 不得残留未落盘状态）", async () => {
    const { store } = fixture();
    const repo = await NativeConfig.create(store);
    const kept = { id: "em-image-t1", name: "gpt-image-2", protocol: "openai", baseUrl: "https://example.invalid/v1", model: "gpt-image-2", apiKey: "sk-test" };
    await repo.setNativeAi({ customImages: [kept] });
    const runtime = await repo.getRuntime();
    const rejected = { ...kept, id: "em-image-t2", model: "wanx-v1" };
    await expect(repo.setNativeAi({ customImages: [kept, rejected], imageModel: { provider: "openrouter", model: "ghost" } }))
      .rejects.toThrow("Image model is unavailable");
    expect(runtime.getModelOfType("image", rejected.id, rejected.model)).toBeUndefined();
    expect(runtime.getModelOfType("image", kept.id, kept.model)).toBeDefined();
    expect(store.getSettings().nativeAi?.customImages?.map(endpoint => endpoint.id)).toEqual([kept.id]);
  });

  it("rolls back files and virtual-model registration when the synchronous projection fails", async () => {
    const { store, file } = fixture();
    atomicWrite(file("models"), encode({ providers: { local: { api: "openai-completions", baseUrl: "http://example.invalid", apiKey: "fixture",
      models: [{ id: "strong", contextWindow: 10000, maxTokens: 2000 }, { id: "fast", contextWindow: 10000, maxTokens: 2000 }] } } }));
    const repo = await NativeConfig.create(store);
    const config = { autoRouting: { planning: { provider: "local", model: "strong" }, execution: { provider: "local", model: "fast" } } };
    await repo.setNativeAi(config);
    const runtime = await repo.getRuntime();
    vi.spyOn(runtime, "registerVirtualModel").mockImplementationOnce(() => { throw new Error("projection failure"); });
    await expect(repo.setNativeAi({ autoRouting: { planning: config.autoRouting.planning, execution: config.autoRouting.planning } })).rejects.toThrow("projection failure");
    expect(store.getSettings().nativeAi).toEqual(config);
    expect(runtime.getModel("local", "easymint-auto")).toBeDefined();
  });
  it("rechecks a run that starts while configuration preparation is awaiting", async () => {
    const { store, file } = fixture();
    atomicWrite(file("models"), encode({ providers: { local: { api: "openai-completions", baseUrl: "http://example.invalid", apiKey: "fixture",
      models: [{ id: "strong", contextWindow: 10000, maxTokens: 2000 }, { id: "fast", contextWindow: 10000, maxTokens: 2000 }] } } }));
    const repo = await NativeConfig.create(store);
    const config = { autoRouting: { planning: { provider: "local", model: "strong" }, execution: { provider: "local", model: "fast" } } };
    await repo.setNativeAi(config);
    let finish!: () => void, entered!: () => void, busy = false;
    const gate = new Promise<void>(resolve => { finish = resolve; });
    const ready = new Promise<void>(resolve => { entered = resolve; });
    const refresh = repo.refresh.bind(repo);
    vi.spyOn(repo, "refresh").mockImplementationOnce(async () => { entered(); await gate; return refresh(); });
    const saving = repo.setNativeAi({}, () => { if (busy) throw new Error("run started during preparation"); });
    await ready; busy = true; finish();
    await expect(saving).rejects.toThrow("run started during preparation");
    expect(store.getSettings().nativeAi).toEqual(config);
  });

  it("refuses a 0.28-era flat config instead of silently dropping providers", async () => {
    const { store } = fixture({ apiProviders: { current: "a", configs: { a: custom } } });
    await expect(NativeConfig.create(store)).rejects.toThrow(/0\.28/);
  });

  it("ignores a dangling default provider instead of inventing an empty entry", async () => {
    const { store, file } = await seeded({ apiProviders: { current: custom.id, configs: { [custom.id]: custom } } });
    atomicWrite(file("settings"), encode({ defaultProvider: "ghost", defaultModel: "m" }));
    const repo = await NativeConfig.create(store);
    const view = repo.view().apiProviders;
    expect(view.configs.ghost).toBeUndefined();
    expect(view.current).not.toBe("ghost");
    expect(Object.keys(view.configs)).toContain(custom.id);
  });

  it("把 SDK 数据档里有的供应商投影为内置，其余为自定义", async () => {
    // 内置/自定义由 pi-init-static 能否按 id 读到 SDK 数据档决定。azure 曾因手维护清单没跟上
    // SDK 1.0.3 的改名而被判成自定义（设置页变成可编辑表单、手动加的模型继承不到能力）。
    const { store, file } = fixture();
    const provider = { api: "openai-completions", baseUrl: "http://example.invalid", apiKey: "fixture",
      models: [{ id: "m", contextWindow: 10000, maxTokens: 2000 }] };
    atomicWrite(file("models"), encode({ providers: { azure: provider, meta: provider, "my-gateway": provider } }));
    const repo = await NativeConfig.create(store);
    const configs = repo.view().apiProviders.configs;
    expect(configs["azure"]?.presetId).toBe("azure");
    expect(configs["meta"]?.presetId).toBe("meta");
    expect(configs["my-gateway"]?.presetId).toBe("custom");
  });

  it("prunes session-cache bindings that point at a provider which no longer exists", async () => {
    const { dir, store } = await seeded({ apiProviders: { current: custom.id, configs: { [custom.id]: custom } } });
    const cache = path.join(dir, "session-cache");
    fs.mkdirSync(cache, { recursive: true });
    atomicWrite(path.join(cache, "valid.json"), encode({ provider: custom.id, model: "test-model" }));
    atomicWrite(path.join(cache, "ghost.json"), encode({ provider: "ghost", model: "test-model" }));
    await NativeConfig.create(store);
    expect(read(path.join(cache, "valid.json")).provider).toBe(custom.id);
    expect(read(path.join(cache, "ghost.json")).provider).toBeUndefined();
    expect(read(path.join(cache, "ghost.json")).model).toBeUndefined();
  });

  it("clears a cached model name that no configured provider lists", async () => {
    const { dir, store } = await seeded({ apiProviders: { current: custom.id, configs: { [custom.id]: custom } } });
    const cache = path.join(dir, "session-cache");
    fs.mkdirSync(cache, { recursive: true });
    atomicWrite(path.join(cache, "known.json"), encode({ model: "test-model" }));
    atomicWrite(path.join(cache, "orphan.json"), encode({ model: "deepseek-v4-flash" }));
    await NativeConfig.create(store);
    expect(read(path.join(cache, "known.json")).model).toBe("test-model");
    // 只在已删除供应商名下出现过的模型名（现格式缓存不记 provider）→ 解析必失败，清掉
    expect(read(path.join(cache, "orphan.json")).model).toBeUndefined();
  });

  it("keeps a cached model that another configured provider still lists", async () => {
    // 当前供应商是 custom，缓存里的模型属于 custom-two：切回来还要能恢复，不能按当前供应商判断
    const two = { ...custom, id: "custom-two", name: "Two", model: "other-model",
      models: ["other-model"], extraModels: [{ id: "other-model", name: "Other", contextWindow: 100000, maxTokens: 8000 }] };
    const { dir, store } = await seeded({ apiProviders: { current: custom.id, configs: { [custom.id]: custom, [two.id]: two } } });
    const cache = path.join(dir, "session-cache");
    fs.mkdirSync(cache, { recursive: true });
    atomicWrite(path.join(cache, "other.json"), encode({ model: "other-model" }));
    await NativeConfig.create(store);
    expect(read(path.join(cache, "other.json")).model).toBe("other-model");
  });

  it("keeps a cached model that a configured provider lists from a refreshed catalog", async () => {
    const { dir, store } = await seeded({ apiProviders: { current: custom.id, configs: { [custom.id]: custom } } });
    atomicWrite(path.join(dir, "agent", "models-store.json"), encode({ [custom.id]: { models: [{ id: "dynamic-model" }] } }));
    const cache = path.join(dir, "session-cache");
    fs.mkdirSync(cache, { recursive: true });
    atomicWrite(path.join(cache, "dynamic.json"), encode({ model: "dynamic-model" }));
    await NativeConfig.create(store);
    expect(read(path.join(cache, "dynamic.json")).model).toBe("dynamic-model");
  });

  it("clears session-cache bindings in the same save that deletes the provider", async () => {
    const two = { ...custom, id: "custom-two", name: "Two" };
    const { dir, store } = await seeded({ apiProviders: { current: custom.id, configs: { [custom.id]: custom, [two.id]: two } } });
    const cache = path.join(dir, "session-cache");
    fs.mkdirSync(cache, { recursive: true });
    atomicWrite(path.join(cache, "bound.json"), encode({ provider: two.id, model: "test-model" }));
    const repo = await NativeConfig.create(store);
    const view = repo.view().apiProviders;
    delete view.configs[two.id];
    await repo.saveProviders(view);
    expect(read(path.join(cache, "bound.json")).provider).toBeUndefined();
  });

  it("keeps config backups bounded instead of growing one per save", async () => {
    const { dir, store } = await seeded({ apiProviders: { current: custom.id, configs: { [custom.id]: custom } } });
    const backups = path.join(dir, "config-backups");
    fs.mkdirSync(backups, { recursive: true });
    for (let index = 0; index < 25; index += 1) fs.mkdirSync(path.join(backups, `old-${index}`));
    const repo = await NativeConfig.create(store);
    const view = repo.view().apiProviders;
    view.configs[custom.id] = { ...view.configs[custom.id]!, name: "Renamed" };
    await repo.saveProviders(view);
    expect(fs.readdirSync(backups).length).toBeLessThanOrEqual(20);
  });

  it("writes nothing on a fresh install that has no native config yet", async () => {
    const { dir, store } = fixture();
    await NativeConfig.create(store);
    expect(fs.existsSync(path.join(dir, "agent"))).toBe(false);
  });

  it("rejects invalid model edits and stale saves without changing credentials or disk", async () => {
    const { store, file } = await seeded({ apiProviders: { current: custom.id, configs: { [custom.id]: custom } } });
    const repo = await NativeConfig.create(store);
    const view = repo.view().apiProviders;
    (view.configs[custom.id]!.extraModels![0] as any).input = ["invalid"];
    const before = fs.readFileSync(file("models"), "utf8");
    // 报错必须指向**用户真正的 models.json**，而不是内部临时校验文件（.validate-models-<uuid>.json）：
    // 后者在用户机器上根本不存在，用户拿着它只会以为升级搞坏了东西。
    const failure = await repo.saveProviders(view).catch((e: Error) => e.message) as string;
    expect(failure).toContain("无法通过校验");
    expect(failure).toContain(path.join("agent", "models.json"));
    expect(failure).not.toContain(".validate-models-");
    expect(fs.readFileSync(file("models"), "utf8")).toBe(before);
    const stale = repo.view().apiProviders;
    await repo.setThinkingLevel("low");
    await expect(repo.saveProviders(stale)).rejects.toThrow("已更新");
  }, 60000);

  it("rejects adding a provider without an API key; re-saving an existing one is not blocked", async () => {
    const { store, file } = fixture();
    const repo = await NativeConfig.create(store);
    // 新增 + 空 key → 拒绝，且不写凭据条目（auth.json 本身在初始化时就会被 SDK 建为空文件）
    const first = repo.view().apiProviders;
    await expect(repo.saveProviders({ ...first, configs: { ...first.configs, [custom.id]: { ...custom, apiKey: "" } } }))
      .rejects.toThrow("缺少 API Key");
    expect(read(file("auth"))[custom.id]).toBeUndefined();
    expect(fs.existsSync(file("models"))).toBe(false);
    // 新增 + 带 key → 成功
    const second = repo.view().apiProviders;
    await repo.saveProviders({ ...second, configs: { ...second.configs, [custom.id]: custom } });
    expect(read(file("auth"))[custom.id]).toEqual({ type: "api_key", key: "test-key" });
    // 编辑态（凭据已在 auth.json）→ 不被拦
    await repo.saveProviders(repo.view().apiProviders);
    expect(read(file("auth"))[custom.id].key).toBe("test-key");
  }, 60000);

  it("recovers a partially completed transaction before reading configuration", async () => {
    const { dir } = fixture();
    const target = path.join(dir, "agent", "settings.json");
    atomicWrite(target, encode({ defaultModel: "after" }));
    atomicWrite(path.join(dir, "native-config-transaction.json"), encode({ version: 1, backup: "test", changes: [
      { file: target, before: encode({ defaultModel: "before" }), after: encode({ defaultModel: "after" }) },
    ] }));
    await new NativeConfigStorage(dir).initialize();
    expect(read(target).defaultModel).toBe("before");
    expect(fs.existsSync(path.join(dir, "native-config-transaction.json"))).toBe(false);
  });

  it("does not overwrite an independent edit when recovering", async () => {
    const { dir } = fixture(); const target = path.join(dir, "agent", "settings.json");
    atomicWrite(target, encode({ defaultModel: "external" }));
    atomicWrite(path.join(dir, "native-config-transaction.json"), encode({ version: 1, backup: "test", changes: [
      { file: target, before: "{}", after: encode({ defaultModel: "after" }) },
    ] }));
    const storage = new NativeConfigStorage(dir);
    await expect(storage.initialize()).rejects.toThrow("外部修改");
    await expect(storage.commit(new Map([[target, {}]]), "new-edit")).rejects.toThrow("未完成");
    expect(read(target).defaultModel).toBe("external");
  });
  it("rolls back earlier credential writes when a later file write fails", async () => {
    const { dir, file } = fixture();
    const storage = new NativeConfigStorage(dir); await storage.initialize();
    atomicWrite(file("settings"), encode({ defaultModel: "before" }));
    const rename = fs.renameSync;
    let failOnce = true;
    vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
      if (to === file("settings") && failOnce) { failOnce = false; throw new Error("simulated write failure"); }
      return rename(from, to);
    });
    await expect(storage.commit(new Map([
      [file("auth"), { test: { type: "api_key", key: "new-key" } }],
      [file("settings"), { defaultModel: "after" }],
    ]), "failure-test")).rejects.toThrow("simulated write failure");
    expect(fs.existsSync(file("auth"))).toBe(false);
    expect(read(file("settings"))).toEqual({ defaultModel: "before" });
    expect(fs.existsSync(path.join(dir, "native-config-transaction.json"))).toBe(false);
  });

  it("refuses newer migration versions and preserves the original", async () => {
    const { dir, store } = fixture({ nativeConfigVersion: 2, future: "keep" });
    await expect(NativeConfig.create(store)).rejects.toThrow("更新版本");
    expect(read(path.join(dir, "em-settings.json"))).toEqual({ nativeConfigVersion: 2, future: "keep" });
  });

  it("keeps runtime identity after editing and rejects an old editor even with a fresh list revision", async () => {
    const { store } = await seeded({ apiProviders: { current: custom.id, configs: { [custom.id]: custom } } });
    const repo = await NativeConfig.create(store);
    const runtime = await repo.getRuntime();
    const oldEditor = repo.view().apiProviders.configs[custom.id]!;
    await repo.setThinkingLevel("high");
    expect(await repo.getRuntime()).toBe(runtime);
    const fresh = repo.view().apiProviders;
    fresh.configs[custom.id] = { ...oldEditor, name: "Stale edit" };
    await expect(repo.saveProviders(fresh)).rejects.toThrow("编辑期间已更新");
  }, 60000);

  it("persists a selected model as the pi-native default", async () => {
    const { store, file } = await seeded({ apiProviders: { current: custom.id, configs: { [custom.id]: custom } } });
    const repo = await NativeConfig.create(store);
    const view = repo.view().apiProviders;
    const second = { id: "second-model", name: "Second", contextWindow: 64000, maxTokens: 8000 };
    view.configs[custom.id]!.extraModels = [...(view.configs[custom.id]!.extraModels ?? []), second];
    await repo.saveProviders(view);
    await repo.setDefaultModel(second.id);
    expect(read(file("settings"))).toMatchObject({ defaultProvider: custom.id, defaultModel: second.id });
    expect(repo.view().model).toBe(second.id);
  }, 60000);

});

it("does not expose Pi CLI's Google OAuth client from the EasyMint runtime", async () => {
  vi.stubEnv("EASYMINT_GOOGLE_AI_ULTRA_APPROVED", "false");
  try {
    const { store } = fixture();
    const runtime = await (await getNativeConfig(store)).getRuntime();
    expect(runtime.getProvider("google-ai-ultra")?.auth.oauth).toBeUndefined();
    expect(runtime.getModels("google-ai-ultra")).toEqual([]);
    await runtime.refresh({ allowNetwork: false });
    expect(runtime.getProvider("google-ai-ultra")?.auth.oauth).toBeUndefined();
  } finally { vi.unstubAllEnvs(); }
});

it("reuses only a matching provider key and stores the reference rather than another secret",async()=>{
 const {store,file,dir}=fixture();
 atomicWrite(file("auth"),encode({openai:{type:"api_key",key:"sk-test-image-source"}}));
 const repo=await NativeConfig.create(store);
 const endpoint={id:"em-image-a",name:"OpenAI",protocol:"openai",model:"gpt-image-2.6-flare",apiKey:"",keySource:"openai",baseUrl:"https://api.openai.com/v1"};
 const save=()=>repo.setNativeAi({imageEnabled:true,imageModel:{provider:endpoint.id,model:endpoint.model},customImages:[endpoint]});
 await save();
 const runtime=await repo.getRuntime();
 expect((await runtime.getAvailableOfType("image",endpoint.id)).length).toBeGreaterThan(0);
 expect(fs.readFileSync(path.join(dir,"em-settings.json"),"utf8")).not.toContain("sk-test-image-source");
 endpoint.baseUrl="https://other.invalid/v1";
 await save();
 expect(await runtime.getAvailableOfType("image",endpoint.id)).toEqual([]);
});

it("keeps a same-ID image declaration separate when editing a chat catalog",async()=>{
 const {store,file}=fixture();
 const image={type:"image",id:"shared",name:"Art",api:"openrouter-images"};
 const chat={id:"shared",name:"Chat",contextWindow:8000,maxTokens:2000};
 atomicWrite(file("models"),encode({providers:{local:{api:"openai-completions",apiKey:"test",baseUrl:"https://example.invalid/v1",models:[chat,image]}}}));
 const repo=await NativeConfig.create(store);
 const view=repo.view().apiProviders;
 const config=view.configs.local!;
 expect(config.extraModels).toHaveLength(1);
 config.extraModels=[{...chat,name:"Updated"}];
 await repo.saveProviders(view);
 expect(read(file("models")).providers.local.models).toEqual([expect.objectContaining({name:"Updated"}),image]);
});

it("merges per-window native AI edits against the latest committed fields, including simultaneous saves",async()=>{
  const {store}=fixture();
  const repo=await NativeConfig.create(store);
  const endpoint={id:"em-image-saved",name:"fixture",protocol:"openai",baseUrl:"https://example.invalid/v1",model:"gpt-image-2",apiKey:"local-test"};
  const base={imageEnabled:true,customImages:[endpoint],imageModel:{provider:endpoint.id,model:endpoint.model}};
  await repo.setNativeAi(base);
  const prompts=[{id:"p",title:"watercolor",prompt:"pastel"}];
  await Promise.all([
    repo.setNativeAi({base,changes:{imageEnabled:false}}),
    repo.setNativeAi({base,changes:{imagePrompts:prompts}}),
    repo.setNativeAi({base,changes:{autoRouting:null}}),
  ]);
  expect(store.getSettings().nativeAi).toEqual({...base,imageEnabled:false,imagePrompts:prompts});
  await repo.setNativeAi({base,changes:{customImages:[],imageModel:null}});
  await repo.setNativeAi({base,changes:{autoRouting:null}});
  expect(store.getSettings().nativeAi).toEqual({imageEnabled:false,imagePrompts:prompts,customImages:[]});
  await expect(repo.setNativeAi({base,changes:{imagePrompts:[]}})).rejects.toThrow("another window");
  expect(store.getSettings().nativeAi?.imagePrompts).toEqual(prompts);
});

it("opens the image controls when the saved model has disappeared without picking another paid model",async()=>{
  const {store}=fixture();
  const repo=await NativeConfig.create(store);
  const base={imageEnabled:false,imageModel:{provider:"openrouter",model:"retired-model"},imagePrompts:[{id:"p",title:"art",prompt:"draw"}]};
  await repo.setNativeAi(base);
  await repo.setNativeAi({base,changes:{imageEnabled:true}});
  const reopened=store.getSettings().nativeAi!;
  expect(reopened).toEqual({imageEnabled:true,imagePrompts:base.imagePrompts});
  const {imageToolsAvailable}=await import("../../shared/native-ai");
  expect(imageToolsAvailable(reopened)).toBe(false);
  const endpoint={id:"em-image-next",name:"New",protocol:"openai",baseUrl:"https://example.invalid/v1",model:"gpt-image-2",apiKey:"local-test"};
  await repo.setNativeAi({base:reopened,changes:{customImages:[endpoint],imageModel:{provider:endpoint.id,model:endpoint.model}}});
  expect(imageToolsAvailable(store.getSettings().nativeAi)).toBe(true);
});
