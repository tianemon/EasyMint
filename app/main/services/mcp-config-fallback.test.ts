/**
 * 归位迁移的**读取面**守卫：迁移失败（best-effort，不阻断启动）时的回落行为。
 *
 * 为什么单独一个文件：迁移测试只验「搬得对不对」，而真正会伤到用户的是
 * 「搬不动的那段时间里读写指向不一致」。实测踩过一次——`readUserMcpServers()`
 * 做了回落（扫描能看到旧位置的 server），但 `getMcpServerConfig()` 仍固定读新位置，
 * 于是扫描列出用户级 server、点进去却说「配置已不存在」：`__mcp-scope.test.ts` 两条用例红。
 *
 * 本文件锚定的不变量：**读与写必须落在同一个生效文件上**。否则用户在设置页改一个 server 时，
 * 配置会被劈成两份（旧文件里的原有条目 + 新文件里刚写的一条），下次读新文件非空就不再回落，
 * 其余 server 看起来"消失"。新版凭据的 URL 隔离与密文往返由 mcp-auth-store.test.ts 覆盖。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  app: { isPackaged: false, getPath: () => os.tmpdir() },

}));

const roots: string[] = [];
let home: string;

function writeAt(dir: string, name: string, content: string): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), content);
}

function servers(dir: string, name: string): string[] {
  const file = path.join(dir, name);
  if (!fs.existsSync(file)) return [];
  return Object.keys((JSON.parse(fs.readFileSync(file, "utf8")).mcpServers ?? {}) as Record<string, unknown>);
}

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "em-mcp-fallback-"));
  roots.push(home);
  process.env.EASYMINT_HOME = home;
  vi.spyOn(os, "homedir").mockReturnValue(home);
});

afterEach(() => {
  delete process.env.EASYMINT_HOME;
  for (const dir of roots.splice(0)) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
  }
  vi.resetModules();
  vi.restoreAllMocks();
});

async function loadService() {
  vi.resetModules();
  return import("./mcp-service");
}

describe("MCP 配置：唯一位置与首次落点", () => {

  it("preserves legacy vision settings for custom MCP servers without reviving the removed built-in", async () => {
    const vision = { mode: "anthropic", baseUrl: "https://example.test", model: "legacy", apiKey: "legacy-key" };
    const savedVision = { ...vision };
    const settings = { capabilities: { vision, web: { apiKey: "web-key" } }, env: { CUSTOM_TOKEN: "token" } };
    writeAt(home, "em-settings.json", JSON.stringify(settings));
    writeAt(path.join(home, "agent"), "mcp.json", JSON.stringify({
      mcpServers: { custom: { type: "stdio", command: "test", env: { VISION_API_KEY: "" } } },
    }));
    const mcp = await loadService();
    const required = mcp.getMcpRequiredKeys();
    expect(required["easymint-vision"]).toBeUndefined();
    expect(required.custom).toMatchObject({ VISION_API_KEY: "已配置" });
    expect(required["easymint-web-fetch"]).toEqual({ TAVILY_API_KEY: "已配置" });

    const { apiKeysFromDisk, applyApiKeysToDisk } = await import("./em-settings-schema");
    const keys = apiKeysFromDisk(settings);
    expect(keys).toMatchObject({ VISION_API_KEY: "legacy-key", TAVILY_API_KEY: "web-key", CUSTOM_TOKEN: "token" });
    applyApiKeysToDisk(settings, { ...keys, TAVILY_API_KEY: "updated-web-key" });
    expect(settings.capabilities.vision).toEqual(savedVision);
    expect(settings.capabilities.web.apiKey).toBe("updated-web-key");
  });

  it("新位置已有配置时完全接管旧位置", async () => {
    writeAt(path.join(home, "agent"), "mcp.json", JSON.stringify({
      mcpServers: { current: { type: "stdio", command: "c", args: [] } },
    }));
    writeAt(home, "mcp.json", JSON.stringify({
      mcpServers: { stale: { type: "stdio", command: "s", args: [] } },
    }));
    const mcp = await loadService();

    expect(mcp.getMcpConfigPath()).toBe(path.join(home, "agent", "mcp.json"));
    expect(mcp.scanMcpServers().map((s) => s.name)).toEqual(["current"]);
    expect(mcp.saveMcpServer("added", { type: "stdio", command: "d", args: [] }).ok).toBe(true);
    expect(servers(path.join(home, "agent"), "mcp.json").sort()).toEqual(["added", "current"]);
    // 旧文件原样保留（破坏性删除交由迁移/用户处理），但不再被读
    expect(servers(home, "mcp.json")).toEqual(["stale"]);
  });

  it("两边都没有配置时，新位置是首选落点", async () => {
    const mcp = await loadService();
    expect(mcp.getMcpConfigPath()).toBe(path.join(home, "agent", "mcp.json"));
    expect(mcp.saveMcpServer("fresh", { type: "stdio", command: "f", args: [] }).ok).toBe(true);
    expect(servers(path.join(home, "agent"), "mcp.json")).toEqual(["fresh"]);
  });

  it("deleting the final current server never resurrects preserved legacy definitions", async () => {
    writeAt(path.join(home, "agent"), "mcp.json", JSON.stringify({ mcpServers: { current: { type: "stdio", command: "current" } } }));
    writeAt(home, "mcp.json", JSON.stringify({ mcpServers: { stale: { type: "stdio", command: "stale" } } }));
    const mcp = await loadService();
    expect(mcp.deleteMcpServer("current").ok).toBe(true);
    expect(mcp.getMcpConfigPath()).toBe(path.join(home, "agent", "mcp.json"));
    expect(mcp.scanMcpServers()).toEqual([]);
  });

  it("seedDefaultMcp 默认停用 codegraph，且用户手动启用后不再自动关", async () => {
    const mcp = await loadService();
    mcp.seedDefaultMcp();
    const config = JSON.parse(fs.readFileSync(mcp.getMcpConfigPath(), "utf8"));
    // 条目保留在配置里，设置页仍可一键开启
    expect(Object.keys(config.mcpServers)).toContain("codegraph");
    expect(mcp.scanMcpServers().find((s) => s.name === "codegraph")?.enabled).toBe(false);
    // 只关 codegraph，不影响另一个默认项
    expect(mcp.scanMcpServers().find((s) => s.name === "playwright")?.enabled).toBe(true);

    mcp.toggleMcpServer("codegraph", true);
    expect(mcp.scanMcpServers().find((s) => s.name === "codegraph")?.enabled).toBe(true);
    (await loadService()).seedDefaultMcp();
    expect(mcp.scanMcpServers().find((s) => s.name === "codegraph")?.enabled).toBe(true);
  });

  it.each([false, true])("pins the legacy Playwright preset and preserves customized presets (%s)", async customized => {
    const config = { type: "stdio", command: "npx", args: ["@playwright/mcp@latest", "--headless"],
      ...(customized ? { env: { PLAYWRIGHT_MCP_ISOLATED: "true" } } : {}) };
    writeAt(path.join(home, "agent"), "mcp.json", JSON.stringify({ mcpServers: { playwright: config } }));
    const mcp = await loadService();
    mcp.seedDefaultMcp();
    mcp.seedDefaultMcp();
    const saved = JSON.parse(fs.readFileSync(mcp.getMcpConfigPath(), "utf8"));
    expect(saved.mcpServers.playwright).toEqual(customized ? config : {
      type: "stdio", command: "npx", args: ["--yes", "@playwright/mcp@0.0.85", "--headless"],
    });
  });

  it("does not publish CodeGraph when the default-off settings cannot be saved, and retries safely", async () => {
    fs.mkdirSync(path.join(home, "em-settings.json"), { recursive: true });
    const mcp = await loadService();
    mcp.seedDefaultMcp();
    expect(fs.existsSync(path.join(home, "agent", "mcp.json"))).toBe(false);
    fs.rmSync(path.join(home, "em-settings.json"), { recursive: true });
    mcp.seedDefaultMcp();
    expect(mcp.scanMcpServers().find(s => s.name === "codegraph")?.enabled).toBe(false);
  });

  it("删除 codegraph 后下次播种仍保持停用", async () => {
    const mcp = await loadService();
    mcp.seedDefaultMcp();
    expect(mcp.deleteMcpServer("codegraph").ok).toBe(true);
    (await loadService()).seedDefaultMcp();
    expect(mcp.scanMcpServers().find((s) => s.name === "codegraph")?.enabled).toBe(false);
  });

  it("首次播种 codegraph 时，即使用户点过其它 MCP 开关也默认停用", async () => {
    writeAt(home, "em-settings.json", JSON.stringify({ mcp: { hidden: ["playwright"] } }));
    const mcp = await loadService();
    mcp.seedDefaultMcp();
    expect(mcp.scanMcpServers().find((s) => s.name === "codegraph")?.enabled).toBe(false);
  });

  it.each([true, false])("保留旧版默认 CodeGraph 的启用状态：%s", async (enabled) => {
    writeAt(path.join(home, "agent"), "mcp.json", JSON.stringify({ mcpServers: {
      codegraph: { type: "stdio", command: "codegraph", args: ["serve", "--mcp"] },
    } }));
    writeAt(home, "em-settings.json", JSON.stringify({ mcp: { hidden: enabled ? [] : ["codegraph"] } }));
    const mcp = await loadService();
    mcp.seedDefaultMcp();
    expect(mcp.scanMcpServers().find((s) => s.name === "codegraph")?.enabled).toBe(enabled);
  });
});
