import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { ApiProvidersData, ProviderConfig } from "@shared/platform-presets";
import { uiText } from "../../lib/i18n";

globalThis.window = {
  electronAPI: { platform: "darwin", settings: { get: async () => ({}), set: async () => {} } },
} as never;

vi.mock("../../stores/settings-store", () => {
  const state = {
    defaultProjectDir: "~/EasyMintProject",
    contextThreshold: 75,
    setDefaultProjectDir: (): void => { /* 测试不触发 */ },
    setContextThreshold: (): void => { /* 测试不触发 */ },
  };
  return { useSettingsStore: (sel?: (s: typeof state) => unknown) => (sel ? sel(state) : state) };
});
vi.mock("../ui/ConfirmDialog", () => ({ confirmDialog: async (): Promise<boolean> => true }));

const { ProvidersTab } = await import("./ProvidersTab");
const { WebAccessSection } = await import("./WebAccessSection");
const { isDuplicateProvider, saveProviderConfig } = await import("./ProviderSettings");

const countOf = (html: string, needle: string): number => html.split(needle).length - 1;

describe("联网设置和首次引导共用搜索与抓取配置", () => {
  for (const Component of [ProvidersTab, WebAccessSection]) it(`${Component.name} renders four search keys and independent extraction controls`, () => {
    const html = renderToStaticMarkup(createElement(Component));
    expect(countOf(html, 'aria-label="DeepSeek API Key"')).toBe(1);
    expect(countOf(html, 'aria-label="Tavily API Key"')).toBe(1);
    expect(countOf(html, `aria-label="${uiText("ui.WebCapabilityConfig.provider.baidu")} API Key"`)).toBe(1);
    expect(countOf(html, `aria-label="${uiText("ui.WebCapabilityConfig.provider.doubao")} API Key"`)).toBe(1);
    expect(countOf(html, 'href="https://console.bce.baidu.com/qianfan/ais/console/apiKey"')).toBe(1);
    expect(countOf(html, 'href="https://console.volcengine.com/search-infinity/api-key"')).toBe(1);
    expect(html).toContain(uiText("ui.WebCapabilityConfig.deepseekKeyHint"));
    const radios = html.match(/<input\b[^>]*type="radio"[^>]*>/gu) ?? [];
    const search = radios.filter(input => /name="[^"]*-search"/u.test(input));
    const fetch = radios.filter(input => /name="[^"]*-fetch"/u.test(input));
    expect(search.map(input => input.match(/value="([^"]+)"/u)?.[1])).toEqual(["deepseek", "tavily", "baidu", "doubao"]);
    expect(fetch.map(input => input.match(/value="([^"]+)"/u)?.[1])).toEqual(["deepseek", "tavily", "doubao", "off"]);
    expect(search.filter(input => input.includes('checked=""'))).toHaveLength(1);
    expect(fetch.filter(input => input.includes('checked=""'))).toHaveLength(1);
    // 旧独立识图工具已移除，设置页不再提供失效的视觉 Key 字段。
    expect(countOf(html, "VISION_API_KEY")).toBe(0);
  });
});

/**
 * 「添加供应商」的重复判定。
 *
 * 用户实测（2026-10-25）：配 OpenAI Codex 时账号登录一成功，主进程的投影就把该供应商补进了
 * configs（凭据已在 auth.json），于是点「保存供应商」直接报「该供应商已存在」——
 * 只能关掉设置、重开、改成「编辑」才存得进去。判据必须落在「用户保存过」这件事上。
 */
describe("添加供应商：登录只落凭据不算「已存在」", () => {
  it("没有偏好记录、也没有连接信息（登录刚写凭据）→ 不拦，按新建走", () => {
    expect(isDuplicateProvider(undefined)).toBe(false);
    expect(isDuplicateProvider({ id: "openai-codex", createdAt: 0 } as never)).toBe(false);
  });

  it("用户真正保存过（createdAt > 0）→ 仍要拦下并提示去编辑", () => {
    expect(isDuplicateProvider({ id: "openai-codex", createdAt: 1789468025453 } as never)).toBe(true);
  });

  /**
   * 从 pi 配置导入的供应商只写 models.json、**不写偏好记录**，createdAt 同样是 0。
   * 放行会走 add 形态的 upsert，而 saveProviders 对 baseUrl/apiType/models 的回写是
   * 「表单里为空则删除」→ 把导入来的自定义端点/自添加模型抹掉。这类条目必须仍拦下。
   */
  it("createdAt 0 但带连接信息或自添加模型（导入的供应商）→ 也要拦，别覆盖掉原配置", () => {
    expect(isDuplicateProvider({ id: "custom-1", createdAt: 0, baseUrl: "https://gw.example.com/v1" } as never)).toBe(true);
    expect(isDuplicateProvider({ id: "custom-1", createdAt: 0, apiType: "openai-completions" } as never)).toBe(true);
    expect(isDuplicateProvider({ id: "deepseek", createdAt: 0, extraModels: ["deepseek-x"] } as never)).toBe(true);
  });
});

/**
 * 真正跑在「点了保存之后」的分支。之前的用例只测判断函数本身，
 * 这条把它连到 saveProviderConfig（组件里 handleSave 走的就是它）。
 */
describe("saveProviderConfig：存不存、怎么存", () => {
  /** 主进程视角的配置快照；条目只写本用例关心的字段，故用 as 断言到真实类型 */
  type Saved = ApiProvidersData;

  const codexAfterLogin = { id: "openai-codex", name: "我的Codex", createdAt: 0 } as unknown as ProviderConfig;
  /** 登录刚写凭据、主进程投影出来的那条 + 一个已配置好的 deepseek */
  const savedWithLoginOnly = {
    revision: "r1",
    current: "deepseek",
    configs: {
      deepseek: { id: "deepseek", createdAt: 111, apiKey: "sk-x" },
      "openai-codex": { id: "openai-codex", createdAt: 0 },
    },
  } as unknown as Saved;
  const savedAfterUserSave = {
    revision: "r1",
    current: "deepseek",
    configs: { "openai-codex": { id: "openai-codex", createdAt: 5 } },
  } as unknown as Saved;

  const deps = (saved: Saved | undefined, ok = true) => {
    const persisted: unknown[] = [];
    return {
      persisted,
      deps: {
        readSaved: async () => saved,
        persist: async (data: unknown) => { persisted.push(data); return ok; },
      },
    };
  };

  it("add + 登录投影出来的条目 → 放行成 upsert，并保留其他供应商", async () => {
    const { deps: d, persisted } = deps(savedWithLoginOnly);
    await expect(saveProviderConfig("add", codexAfterLogin, d)).resolves.toBe(true);
    expect(persisted).toHaveLength(1);
    const data = persisted[0] as { configs: Record<string, unknown>; current: string };
    expect(Object.keys(data.configs)).toEqual(["deepseek", "openai-codex"]);
    expect(data.configs["openai-codex"]).toMatchObject({ name: "我的Codex" });
    expect(data.current).toBe("deepseek"); // 已选中的供应商不被新增的顶掉
  });

  it("add + 用户保存过（createdAt>0）→ 抛「已存在」，一个字节都不写", async () => {
    const { deps: d, persisted } = deps(savedAfterUserSave);
    await expect(saveProviderConfig("add", codexAfterLogin, d)).rejects.toThrow("该供应商已存在");
    expect(persisted).toHaveLength(0);
  });

  it("edit → 不再判重（编辑已有条目本来就是覆盖自己）", async () => {
    const { deps: d, persisted } = deps(savedAfterUserSave);
    await expect(saveProviderConfig("edit", { ...codexAfterLogin, createdAt: 5 }, d)).resolves.toBe(true);
    expect(persisted).toHaveLength(1);
  });

  it("没有已保存配置时新建（首装）→ 直接落盘并成为默认供应商", async () => {
    const { deps: d, persisted } = deps(undefined);
    await saveProviderConfig("add", codexAfterLogin, d);
    expect((persisted[0] as { current: string }).current).toBe("openai-codex");
  });

  it("落盘失败 → 原样返回 false（调用方据此不关弹窗）", async () => {
    const { deps: d } = deps(savedWithLoginOnly, false);
    await expect(saveProviderConfig("add", codexAfterLogin, d)).resolves.toBe(false);
  });
});
