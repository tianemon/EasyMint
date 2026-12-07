import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ProtectedMcpTransport } from "./mcp-transport";
import { windowsToolchainAt } from "./windows-toolchain";
import { PLAYWRIGHT_MCP_DEFAULT_ARGS } from "../utils/playwright-mcp";
import { getMcpConfigPath } from "./mcp-service";
import * as paths from "../utils/paths";

const mocks = vi.hoisted(() => ({
  wrap: vi.fn(), release: vi.fn(async () => {}), start: vi.fn(async () => {}), close: vi.fn(async () => {}),
  initialize: vi.fn(async () => ({ ok: true })), send: vi.fn(async (_message: unknown, _options?: { signal?: AbortSignal }) => {}),
  spawn: vi.fn(), pipeMessage: vi.fn(),
  attachJob: vi.fn(), closeJob: vi.fn(), stdio: vi.fn(), fileTransfer: vi.fn(),
  packaged: false, toolchainRoot: "C:\\EasyMint\\resources\\windows-runtime",
}));
vi.mock("electron", () => ({ app: { get isPackaged() { return mocks.packaged; }, getPath: () => "/tmp" } }));
vi.mock("cross-spawn", () => ({ default: mocks.spawn }));
vi.mock("./mcp-service", () => ({ getMcpConfigPath: () => "C:\\Fixture\\agent\\mcp.json" }));
vi.mock("./sandbox/windows-browser-job", () => ({ attachWindowsBrowserJob: mocks.attachJob }));
vi.mock("./playwright-file-broker", () => ({ transferPlaywrightFile: mocks.fileTransfer }));
vi.mock("./permission/execution-context", () => ({ bindExecutionOwner: (value: unknown) => value, createExecutionContext: (_cwd: string, _mode: string, env: Record<string, string> = {}) => ({
  windowsToolchainRoot: mocks.toolchainRoot,
  workspaceRealPath: _cwd,
  runtimeRoot: "F:\\profile\\runtimes\\fixture",
  environment: { TMPDIR: "/tmp/em-runtime", ...env, SAFE: "yes", PATH: "D:\\managed\\bin;C:\\Windows\\System32", LOCALAPPDATA: "D:\\sandbox\\Local" },
}) }));
vi.mock("./sandbox/manager", () => ({ ensureSandbox: mocks.initialize, isSandboxBypassedForMode: (mode: string) => mode === "full", wrapForSandbox: mocks.wrap }));
vi.mock("@earendil-works/pi-mcp", () => ({
  StreamableHttpTransport: class {
    onMessage() {} onError() {} onClose() {} start = mocks.start; close = mocks.close; send = mocks.send;
  },
  StdioTransport: class {
    constructor(options: unknown) { mocks.stdio(options); }
    onMessage(listener: (message: unknown) => void) { mocks.pipeMessage.mockImplementation(listener); }
    onError() {} onClose() {} start = mocks.start; close = mocks.close; send = mocks.send;
  },
  PipeTransport: class {
    constructor(private hooks: { open: (io: { onStdout: () => void; onStderr: () => void }) => Promise<unknown> }) {}
    onMessage(listener: (message: unknown) => void) { mocks.pipeMessage.mockImplementation(listener); }
    private pipe?: { close(): void };
    onError() {} onClose() {} send = mocks.send;
    async close() { this.pipe?.close(); await mocks.close(); }
    async start() { this.pipe = await this.hooks.open({ onStdout: () => {}, onStderr: () => {} }) as { close(): void }; }
  },
}));
let fixtureHome: string;
let fixtureProject: string;
beforeEach(() => {
  fixtureHome = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "em-mcp-test-")));
  fixtureProject = path.join(fixtureHome, "project");
  fs.mkdirSync(fixtureProject);
  vi.stubEnv("EASYMINT_HOME", fixtureHome);
  mocks.fileTransfer.mockImplementation(async (_ctx, _dir, _node, _operation, projectFile, privateFile) => {
    await fs.promises.copyFile(projectFile, privateFile);
  });
});
afterEach(() => {
  mocks.packaged = false;
  mocks.toolchainRoot = "C:\\EasyMint\\resources\\windows-runtime";
  vi.clearAllMocks(); vi.restoreAllMocks(); vi.unstubAllEnvs();
  fs.rmSync(fixtureHome, { recursive: true, force: true });
});
const entry = { name: "fixture", source: "test", config: { command: "node" } };

describe("MCP async transport boundary", () => {
  it("forwards the SDK request cancellation lifetime to HTTP, including an already cancelled signal", async () => {
    const transport = new ProtectedMcpTransport({ entry: { name: "http", source: "test", config: { type: "http", url: "http://example.invalid" } },
      cwd: "/tmp", owner: "session", mode: () => "standard" });
    await transport.start();
    try {
      const abort = new AbortController();
      const message = { jsonrpc: "2.0" as const, id: 1, method: "tools/list" };
      await transport.send(message, { signal: abort.signal });
      expect(mocks.send).toHaveBeenLastCalledWith(message, { signal: abort.signal });
      abort.abort();
      mocks.send.mockImplementationOnce(async (_message, options) => { options?.signal?.throwIfAborted(); });
      await expect(transport.send(message, { signal: abort.signal })).rejects.toThrow();
    } finally { await transport.close(); }
  });

  it.each(["standard", "full"] as const)("isolates default Playwright browser sessions in %s mode", async mode => {
    mocks.wrap.mockResolvedValue({ kind: "argv", argv: ["node"], env: {}, release: mocks.release });
    const transport = new ProtectedMcpTransport({
      entry: { name: "browser", source: "test", config: { command: "npx", args: ["@playwright/mcp@latest", "--headless"] } },
      cwd: "/tmp/project", owner: "session", mode: () => mode,
    });
    await transport.start();
    if (process.platform !== "win32") expect(mocks.wrap).toHaveBeenCalledWith("'npx' '@playwright/mcp@latest' '--headless' '--isolated'", expect.anything());
    if (mode === "standard") expect(mocks.wrap.mock.calls[0][1].context.environment.PWTEST_SOCKETS_DIR).toBe("/tmp/em-runtime");
    await transport.close();
  });
  it("starts only the verified bundled MCP and system Edge through the Windows compatibility path", async () => {
    const platform = process.platform;
    Object.defineProperty(process, "platform", { value: "win32" });
    mocks.packaged = true;
    const tools = windowsToolchainAt(mocks.toolchainRoot = path.join(fixtureHome, "windows-runtime"));
    const edge = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
    const existsSync = fs.existsSync;
    vi.spyOn(fs, "existsSync").mockImplementation(file => file === tools.playwrightMcp || file === tools.node || existsSync(file));
    const statSync = fs.statSync;
    vi.spyOn(fs, "statSync").mockImplementation(file => file === edge ? ({ isFile: () => true } as fs.Stats) : statSync(file));
    const realpath = fs.realpathSync.native;
    vi.spyOn(fs.realpathSync, "native").mockImplementation(file => file === edge ? edge : realpath(file));
    vi.stubEnv("ProgramFiles(x86)", "C:\\Program Files (x86)");
    vi.stubEnv("NODE_PATH", "F:\\project\\node_modules");
    const once = vi.fn();
    mocks.spawn.mockReturnValue({ pid: 123, stdin: { on: vi.fn() }, stdout: { on: vi.fn() }, stderr: { on: vi.fn() }, once });
    mocks.attachJob.mockReturnValue({ close: mocks.closeJob, stop: async () => { mocks.closeJob(); }, closed: Promise.resolve(), released: true });
    const transport = new ProtectedMcpTransport({
      entry: { name: "playwright", source: getMcpConfigPath(), config: { command: "npx", args: [...PLAYWRIGHT_MCP_DEFAULT_ARGS] } },
      cwd: fixtureProject, owner: "session", mode: () => "standard", validate: vi.fn(),
    });
    try {
      const received = vi.fn();
      transport.onMessage(received);
      await transport.start();
      expect(transport.browserCompatibility).toBe(true);
      expect(mocks.wrap).not.toHaveBeenCalled();
      expect(mocks.spawn).toHaveBeenCalledWith(tools.node, [tools.playwrightMcp, "--headless", "--isolated", "--sandbox",
        "--ignore-roots", "--no-webmcp", "--output-dir", expect.stringContaining("easymint-playwright-"),
        "--browser", "msedge", "--executable-path", edge], expect.objectContaining({
        cwd: fixtureProject, env: expect.objectContaining({ TEMP: expect.stringContaining("easymint-playwright-") }),
      }));
      expect(mocks.spawn.mock.lastCall![2].env).not.toHaveProperty("NODE_PATH");
      expect(mocks.attachJob).toHaveBeenCalledWith(123);
      const onExit = once.mock.calls.find(([event]) => event === "exit")?.[1];
      expect(onExit).toBeTypeOf("function");
      onExit();
      expect(mocks.closeJob).toHaveBeenCalledOnce();
      const seen = [{ name: "browser_navigate" }, { name: "browser_run_code_unsafe" }];
      mocks.pipeMessage({ jsonrpc: "2.0", id: 1, result: { tools: seen } });
      expect(received).toHaveBeenCalledWith({ jsonrpc: "2.0", id: 1, result: { tools: [seen[0]] } });
      await expect(transport.send({ jsonrpc: "2.0", id: 2, method: "tools/call",
        params: { name: "browser_run_code_unsafe" } })).rejects.toThrow("仅允许页面操作工具");
      expect(mocks.send).not.toHaveBeenCalled();
      await transport.send({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "browser_navigate" } });
      expect(mocks.send).toHaveBeenCalledOnce();
    } finally {
      await transport.close();
      Object.defineProperty(process, "platform", { value: platform });
    }
  });

  it("runs the packaged Mac preset with the same browser-tool boundary", async () => {
    const platform = process.platform;
    Object.defineProperty(process, "platform", { value: "darwin" });
    mocks.packaged = true;
    vi.spyOn(paths, "getResourcesDir").mockReturnValue("/fixture/EasyMint.app/Contents/Resources");
    const cli = path.join(paths.getResourcesDir(), "playwright-mcp", "node_modules", "@playwright", "mcp", "cli.js");
    const existsSync = fs.existsSync;
    vi.spyOn(fs, "existsSync").mockImplementation(file => file === cli || existsSync(file));
    const transport = new ProtectedMcpTransport({
      entry: { name: "playwright", source: getMcpConfigPath(), config: { command: "npx", args: [...PLAYWRIGHT_MCP_DEFAULT_ARGS] } },
      cwd: fixtureProject, owner: "session", mode: () => "standard", validate: vi.fn(),
    });
    try {
      await transport.start();
      expect(transport.browserCompatibility).toBe(true);
      expect(mocks.wrap).not.toHaveBeenCalled();
      expect(mocks.stdio).toHaveBeenCalledWith(expect.objectContaining({
        command: process.execPath, args: expect.arrayContaining([cli, "--sandbox", "--no-webmcp"]),
        env: expect.objectContaining({ ELECTRON_RUN_AS_NODE: "1" }),
      }));
      await expect(transport.send({ jsonrpc: "2.0", id: 1, method: "tools/call",
        params: { name: "browser_run_code_unsafe" } })).rejects.toThrow("仅允许页面操作工具");
      expect(mocks.send).not.toHaveBeenCalled();
    } finally {
      await transport.close();
      Object.defineProperty(process, "platform", { value: platform });
    }
  });

  it("removes a cancelled upload's private copy while the MCP connection stays open", async () => {
    const platform = process.platform;
    Object.defineProperty(process, "platform", { value: "darwin" });
    mocks.packaged = true;
    vi.spyOn(paths, "getResourcesDir").mockReturnValue("/fixture/EasyMint.app/Contents/Resources");
    const cli = path.join(paths.getResourcesDir(), "playwright-mcp", "node_modules", "@playwright", "mcp", "cli.js");
    const existsSync = fs.existsSync;
    vi.spyOn(fs, "existsSync").mockImplementation(file => file === cli || existsSync(file));
    fs.writeFileSync(path.join(fixtureProject, "upload.txt"), "upload fixture");
    const transport = new ProtectedMcpTransport({
      entry: { name: "playwright", source: getMcpConfigPath(), config: { command: "npx", args: [...PLAYWRIGHT_MCP_DEFAULT_ARGS] } },
      cwd: fixtureProject, owner: "session", mode: () => "standard", validate: vi.fn(),
    });
    const received = vi.fn();
    transport.onMessage(received);
    try {
      await transport.start();
      const controller = new AbortController();
      await transport.send({ jsonrpc: "2.0", id: 8, method: "tools/call", params: {
        name: "browser_file_upload", arguments: { paths: ["upload.txt"] },
      } }, { signal: controller.signal });
      const privateFile = mocks.fileTransfer.mock.calls[0]![5];
      expect(fs.existsSync(privateFile)).toBe(true);
      controller.abort();
      await vi.waitFor(() => expect(fs.existsSync(privateFile)).toBe(false));
      mocks.pipeMessage({ jsonrpc: "2.0", id: 8, result: {} });
      expect(received).not.toHaveBeenCalled();
      expect(transport.browserCompatibility).toBe(true);
    } finally {
      await transport.close();
      Object.defineProperty(process, "platform", { value: platform });
    }
  });

  it.each([
    { source: "F:\\project\\.easymint\\mcp.json", args: [...PLAYWRIGHT_MCP_DEFAULT_ARGS], env: undefined },
    { source: getMcpConfigPath(), args: ["@playwright/mcp", "--headless"], env: undefined },
    { source: getMcpConfigPath(), args: [...PLAYWRIGHT_MCP_DEFAULT_ARGS], env: { PLAYWRIGHT_MCP_BROWSER: "chrome" } },
  ])("keeps other Windows Playwright configurations on the sandbox path", async config => {
    const platform = process.platform;
    Object.defineProperty(process, "platform", { value: "win32" });
    mocks.packaged = true;
    mocks.wrap.mockResolvedValue({ kind: "argv", argv: ["node"], env: {}, release: mocks.release });
    const transport = new ProtectedMcpTransport({
      entry: { name: "playwright", source: config.source, config: { command: "npx", args: config.args, env: config.env } },
      cwd: "F:\\project", owner: "session", mode: () => "standard", validate: vi.fn(),
    });
    try {
      await transport.start();
      expect(transport.browserCompatibility).toBe(false);
      expect(mocks.wrap).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
        windowsArgv: expect.arrayContaining(["npx", ...config.args]),
      }));
      expect(mocks.spawn).not.toHaveBeenCalled();
    } finally {
      await transport.close();
      Object.defineProperty(process, "platform", { value: platform });
    }
  });

  it("creates a unique explicit Windows full-access profile and removes it on close", async () => {
    const platform = process.platform;
    Object.defineProperty(process, "platform", { value: "win32" });
    mocks.wrap.mockResolvedValue({ kind: "argv", argv: ["node"], env: {}, release: mocks.release });
    const transports = ["a", "b"].map(owner => new ProtectedMcpTransport({
      entry: { name: "browser", source: "test", config: { command: "npx", args: ["@playwright/mcp"] } },
      cwd: "/tmp/project", owner, validate: vi.fn(), mode: () => "full",
    }));
    try {
      for (const transport of transports) await transport.start();
      const profiles = mocks.wrap.mock.calls.map(([command]) => /'--user-data-dir' '([^']+)'$/u.exec(command)?.[1]);
      expect(profiles).toHaveLength(2);
      expect(new Set(profiles).size).toBe(2);
      for (const dir of profiles) expect(dir && fs.existsSync(dir)).toBe(true);
      await Promise.all(transports.map(transport => transport.close()));
      for (const dir of profiles) expect(dir && fs.existsSync(dir)).toBe(false);
    } finally {
      await Promise.allSettled(transports.map(transport => transport.close()));
      Object.defineProperty(process, "platform", { value: platform });
    }
  });

  it("only grants the browser compatibility path after configuration validation", async () => {
    mocks.wrap.mockResolvedValue({ kind: "argv", argv: ["node"], env: {}, release: mocks.release });
    const browserEntry = { name: "browser", source: "test", config: { command: "npx", args: ["@playwright/mcp"] } };
    for (const validated of [false, true]) {
      const transport = new ProtectedMcpTransport({ entry: browserEntry, cwd: "/tmp/project", owner: "session", mode: () => "standard",
        ...(validated ? { validate: vi.fn() } : {}),
      });
      await transport.start();
      expect(mocks.wrap.mock.lastCall![1].approvedBrowserMcp).toBe(process.platform !== "darwin" && validated);
      if (process.platform === "darwin") expect(mocks.wrap.mock.lastCall![1].allowCommandExemptions).toBe(false);
      await transport.close();
    }
    mocks.wrap.mockClear();
    const revoked = new ProtectedMcpTransport({ entry: browserEntry, cwd: "/tmp/project", owner: "session", mode: () => "standard",
      validate: () => { throw new Error("approval revoked"); },
    });
    await expect(revoked.start()).rejects.toThrow("approval revoked");
    expect(mocks.wrap).not.toHaveBeenCalled();
  });

  it("preserves an explicit Playwright socket location", async () => {
    mocks.wrap.mockResolvedValue({ kind: "argv", argv: ["node"], env: {}, release: mocks.release });
    const transport = new ProtectedMcpTransport({
      entry: { name: "browser", source: "test", config: { command: "npx", args: ["@playwright/mcp"], env: { PWTEST_SOCKETS_DIR: "/tmp/custom-sockets" } } },
      cwd: "/tmp/project", owner: "session", mode: () => "standard",
    });
    await transport.start();
    expect(mocks.wrap.mock.calls[0][1].context.environment.PWTEST_SOCKETS_DIR).toBe("/tmp/custom-sockets");
    await transport.close();
  });

  it.each(["standard", "full"] as const)("launches a Windows standalone CodeGraph through its own node in %s mode", async mode => {
    const platform = process.platform;
    Object.defineProperty(process, "platform", { value: "win32" });
    try {
      vi.stubEnv("LOCALAPPDATA", "C:\\Users\\Test User\\AppData\\Local");
      vi.stubEnv("CODEGRAPH_INSTALL_DIR", "");
      const bundle = "C:\\Users\\Test User\\AppData\\Local\\codegraph\\current";
      const files = new Set([`${bundle}\\bin\\codegraph.cmd`, `${bundle}\\node.exe`, `${bundle}\\lib\\dist\\bin\\codegraph.js`]);
      vi.spyOn(fs, "existsSync").mockImplementation(value => files.has(String(value)));
      mocks.wrap.mockResolvedValue({ kind: "argv", argv: ["mock-worker"], env: {}, release: mocks.release });
      const transport = new ProtectedMcpTransport({ entry: { name: "codegraph", source: "test", config: { command: "codegraph", args: ["serve", "--mcp"] } }, cwd: "D:\\project", owner: "session", mode: () => mode });
      await transport.start();
      expect(mocks.wrap).toHaveBeenCalledWith(`'${bundle}\\node.exe' '${bundle}\\lib\\dist\\bin\\codegraph.js' 'serve' '--mcp'`, expect.objectContaining({
        context: expect.objectContaining({ environment: expect.objectContaining({
          PATH: expect.stringContaining("D:\\managed\\bin;C:\\Windows\\System32"), LOCALAPPDATA: "D:\\sandbox\\Local",
        }) }), signal: expect.any(AbortSignal),
      }));
      await transport.close();
      expect(mocks.release).toHaveBeenCalledTimes(1);
    } finally { Object.defineProperty(process, "platform", { value: platform }); }
  });

  it("releases exactly once if closed while sandbox preparation is pending", async () => {
    let resolve!: (spec: unknown) => void;
    mocks.wrap.mockReturnValue(new Promise(done => { resolve = done; }));
    const transport = new ProtectedMcpTransport({ entry, cwd: "/tmp", owner: "session", mode: () => "standard" });
    const started = transport.start();
    await vi.waitFor(() => expect(mocks.wrap).toHaveBeenCalled());
    const closed = transport.close();
    resolve({ kind: "argv", argv: ["node"], env: {}, release: mocks.release });
    await expect(started).rejects.toThrow("撤销");
    await closed; await transport.close();
    expect(mocks.start).not.toHaveBeenCalled(); expect(mocks.release).toHaveBeenCalledTimes(1);
  });
  it("cancels the runtime wait when the transport closes", async () => {
    mocks.wrap.mockImplementationOnce((_command, { signal }: { signal: AbortSignal }) =>
      new Promise((_, reject) => {
        signal.throwIfAborted();
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      }));
    const transport = new ProtectedMcpTransport({ entry, cwd: "/tmp", owner: "session", mode: () => "full" });
    const started = transport.start();
    const rejected = expect(started).rejects.toThrow("撤销");
    await vi.waitFor(() => expect(mocks.wrap).toHaveBeenCalled());
    await transport.close();
    await rejected;
    expect(mocks.start).not.toHaveBeenCalled();
    expect(mocks.initialize).not.toHaveBeenCalled();
  });
  it("rechecks mode after async preparation and releases when spawn fails", async () => {
    let mode: "standard" | "readonly" = "standard";
    mocks.wrap.mockImplementation(async () => { mode = "readonly"; return { kind: "argv", argv: ["node"], env: {}, release: mocks.release }; });
    const revoked = new ProtectedMcpTransport({ entry, cwd: "/tmp", owner: "session", mode: () => mode });
    await expect(revoked.start()).rejects.toThrow("撤销"); await revoked.close();
    expect(mocks.release).toHaveBeenCalledTimes(1);
    mode = "standard";
    mocks.wrap.mockResolvedValue({ kind: "argv", argv: ["missing"], env: {}, release: mocks.release });
    mocks.start.mockRejectedValueOnce(new Error("spawn failed"));
    const failed = new ProtectedMcpTransport({ entry, cwd: "/tmp", owner: "session", mode: () => mode });
    await expect(failed.start()).rejects.toThrow("spawn failed"); await failed.close();
    expect(mocks.release).toHaveBeenCalledTimes(2);
  });
  it("readonly rejects before importing/spawning the backend", async () => {
    const transport = new ProtectedMcpTransport({ entry, cwd: "/tmp", owner: "session", mode: () => "readonly" });
    await expect(transport.start()).rejects.toThrow("撤销");
    expect(mocks.wrap).not.toHaveBeenCalled();
  });
});
