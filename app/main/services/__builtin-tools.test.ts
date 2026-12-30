/** Credential readiness for web requests. Registration is covered by web-default-tools.test.ts. */
import { beforeEach, describe, expect, it, vi } from "vitest";

/** 被测模块读的配置文件内容（每次用例前替换） */
let settings: Record<string, unknown> = {};

// vi.mock 会被提升到 import 之前执行，所以这里用静态导入即可（主进程 tsconfig 不允许顶层 await）
vi.mock("node:fs", () => ({
  existsSync: (): boolean => true,
  readFileSync: (): string => JSON.stringify(settings),
}));
// 实现经 utils/paths.ts 的 emHome() 读 homedir，那里用的是**默认导入**（import os from "node:os"）；
// 所以 mock 必须同时给出 default，只提供具名导出会让 emHome 抛 "No default export"。
// 注意 vi.mock 的工厂会被提升到文件顶部，不能在工厂里引用外部变量（要在工厂内部定义）。
vi.mock("node:os", () => {
  const homedir = (): string => "/tmp/fake-home";
  return { homedir, default: { homedir } };
});
vi.mock("electron", () => ({ app: { isPackaged: false } }));

import { isToolEnabled } from "./api-clients";

beforeEach(() => { settings = {}; });

describe("联网请求的凭据是否就绪", () => {
  it("填了 Tavily key 即两项都可用——**配置里根本没有 builtinTools 字段**（旧开关已废弃）", () => {
    settings = { apiKeys: { TAVILY_API_KEY: "tvly-xxx" } };
    expect(isToolEnabled("webSearch")).toBe(true);
    expect(isToolEnabled("webFetch")).toBe(true);
  });

  it("只有旧数据里的开关、没有 key → 仍然不可用（开关不再是生效依据）", () => {
    settings = { builtinTools: { webSearch: true, webFetch: true, vision: true } };
    expect(isToolEnabled("webSearch")).toBe(false);
    expect(isToolEnabled("webFetch")).toBe(false);
  });

  it("旧识图密钥不能用作联网凭据", () => {
    settings = { apiKeys: { VISION_API_KEY: "legacy-key" } };
    expect(isToolEnabled("webSearch")).toBe(false);
    expect(isToolEnabled("webFetch")).toBe(false);
  });

});
