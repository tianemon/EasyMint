import fs from "node:fs";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { parse } from "shell-quote";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentSession, ToolDefinition } from "./pi-sdk";
import { Store } from "./store";
import { createPiSession, disposePiSession } from "./pi-session";
import { approveMcpServer, definitionFingerprint, saveMcpServer, scanMcpServers, type McpServerConfig } from "./mcp-service";
import { closeMcpContexts, getMcpStatus, mcpConnectTimeout, reloadMcpTools, retryMcpServer, toPiMcpEntry } from "./mcp-runtime";

vi.mock("electron", () => ({
  app: { isPackaged: false, getPath: () => os.tmpdir() },
  BrowserWindow: { getAllWindows: () => [], getFocusedWindow: () => null },
  safeStorage: { isEncryptionAvailable: () => false }, shell: { openExternal: vi.fn() },
}));
const sandbox = vi.hoisted(() => ({ release: vi.fn(async () => {}), wrap: vi.fn(), initialize: vi.fn(async () => ({ ok: true })) }));
vi.mock("./sandbox/manager", () => ({
  ensureSandbox: sandbox.initialize, isSandboxBypassedForMode: (mode: string) => mode === "full",
  wrapForSandbox: sandbox.wrap,
}));
vi.mock("./mcp-service", async original => {
  const actual = await original<typeof import("./mcp-service")>();
  return { ...actual, scanMcpServers: vi.fn(actual.scanMcpServers) };
});

let root: string, cwd: string, agentDir: string;
const active: AgentSession[] = [];
const priorHome = process.env.EASYMINT_HOME;
const priorPi = process.env.PI_CODING_AGENT_DIR;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "em-pi-mcp-"));
  cwd = path.join(root, "project"); agentDir = path.join(root, "agent");
  fs.mkdirSync(cwd, { recursive: true }); fs.mkdirSync(agentDir, { recursive: true });
  process.env.EASYMINT_HOME = root; process.env.PI_CODING_AGENT_DIR = agentDir;
  sandbox.release.mockClear(); sandbox.wrap.mockReset(); sandbox.initialize.mockClear();
  sandbox.wrap.mockImplementation(async (command: string, { context }: { context: { environment: Record<string, string> } }) => ({
    kind: "argv", argv: parse(command).map(String), env: context.environment, release: sandbox.release,
  }));
});
afterEach(async () => {
  await Promise.all(active.splice(0).map(disposePiSession));
  if (priorHome === undefined) delete process.env.EASYMINT_HOME; else process.env.EASYMINT_HOME = priorHome;
  if (priorPi === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = priorPi;
  fs.rmSync(root, { recursive: true, force: true });
});
function config(extra: Partial<McpServerConfig> = {}): McpServerConfig {
  return { type: "stdio", command: process.execPath, args: [path.resolve("tests/fixtures/echo-mcp.cjs")], timeout: 2500, ...extra };
}
function writeProject(cfg = config(), name = "echo") {
  fs.mkdirSync(path.join(cwd, ".easymint"), { recursive: true });
  fs.writeFileSync(path.join(cwd, ".easymint/mcp.json"), JSON.stringify({ mcpServers: { [name]: cfg } }));
}
async function waitFor(predicate: () => boolean) {
  const until = Date.now() + 5000;
  while (!predicate()) {
    if (Date.now() > until) throw new Error("MCP did not settle: " + JSON.stringify(getMcpStatus(cwd)));
    await new Promise(resolve => setTimeout(resolve, 15));
  }
}
async function create(mode: () => string = () => "standard", canUseTool = vi.fn(async () => ({ behavior: "allow" as const })), extraTools: ToolDefinition[] = []) {
  const session = await createPiSession({ cwd, agentDir, store: new Store(root), permissionMode: mode(), getPermissionMode: mode, canUseTool, extraTools });
  active.push(session); return session;
}
async function script(session: AgentSession, code: string, id = "outer", signal = new AbortController().signal) {
  const args = { code };
  const toolCall = { id, name: "codemode", arguments: args };
  session.agent.state.messages.push({ role: "assistant", content: [{ type: "toolCall", ...toolCall }], timestamp: Date.now() } as never);
  const gate = await session.agent.beforeToolCall!({ toolCall, args } as never);
  if (gate?.block) throw new Error(gate.reason);
  const tool = session.agent.state.tools.find(tool => tool.name === "codemode")!;
  return tool.execute(id, args, signal);
}
const echoCode = 'const r = await tools.mcp__echo__echo({text:"hello"}); text(r.content[0].text);';

describe("Pi MCP host integration", () => {
  it("gives CodeGraph time to catch up while preserving explicit millisecond timeouts", () => {
    expect(mcpConnectTimeout("codegraph", { type: "stdio", command: "codegraph" })).toBe(30000);
    expect(mcpConnectTimeout("connection-test", { type: "stdio", command: "codegraph" })).toBe(30000);
    expect(mcpConnectTimeout("codegraph", config({ timeout: 1234 }))).toBe(1234);
    expect(mcpConnectTimeout("other", { type: "stdio", command: "node" })).toBe(8000);
  });

  it.each(["initialize", "tools/list"])("cleans up a %s timeout and retries discovery on the next prompt without restarting healthy servers", async phase => {
    const pidFile = path.join(root, "failed.pid");
    const fixture = path.resolve("tests/fixtures/echo-mcp.cjs");
    const firstStart = phase === "initialize" ? "setInterval(()=>{},1000);" : `process.env.EM_ECHO_LIST_DELAY_MS='5000';require(${JSON.stringify(fixture)});`;
    const code = `const fs=require('fs');if(!fs.existsSync(${JSON.stringify(pidFile)})){fs.writeFileSync(${JSON.stringify(pidFile)},String(process.pid));${firstStart}}else{require(${JSON.stringify(fixture)});}`;
    writeProject();
    fs.writeFileSync(path.join(cwd, ".easymint/mcp.json"), JSON.stringify({ mcpServers: {
      echo: config(), codegraph: config({ args: ["-e", code], timeout: 800, requestTimeoutSeconds: phase === "tools/list" ? 0.8 : 10 }),
    } }));
    approveMcpServer(cwd, "echo"); approveMcpServer(cwd, "codegraph");
    const session = await create();
    await waitFor(() => getMcpStatus(cwd).some(status => status.name === "codegraph" && status.state === "failed"));
    const failedPid = Number(fs.readFileSync(pidFile, "utf8"));
    await waitFor(() => { try { process.kill(failedPid, 0); return false; } catch { return true; } });
    if (phase === "initialize") expect(getMcpStatus(cwd).find(status => status.name === "codegraph")?.error).toContain("initialize timed out after 800 ms");
    expect(sandbox.release).toHaveBeenCalledTimes(1);
    // Server discovery runs concurrently; the healthy server may settle after the failing one.
    await waitFor(() => getMcpStatus(cwd).find(status => status.name === "echo")?.state === "connected");
    expect(getMcpStatus(cwd).find(status => status.name === "echo")?.state).toBe("connected");
    await session.extensionRunner.emitBeforeAgentStart({ messageType: "user", prompt: "retry discovery" }, { cwd });
    // 重连已改为后台非阻塞（工具连接不与对话耦合）：prompt 立即返回，等后台落地再断言
    await waitFor(() => getMcpStatus(cwd).find(status => status.name === "codegraph")?.state === "connected");
    expect(getMcpStatus(cwd).find(status => status.name === "codegraph")).toMatchObject({ state: "connected", toolCount: 1 });
    expect(sandbox.wrap).toHaveBeenCalledTimes(3);
    expect(JSON.stringify((await script(session, 'text((await tools.mcp__codegraph__echo({text:"recovered"})).content[0].text);')).content)).toContain("echo:recovered");
  }, 15000);

  // 守护「聊天纯净」：把 before_agent_start 改回 async/await 会让每条消息等 30s 的 MCP 连接超时。
  // SDK 的 emitBeforeAgentStart 本身总是返回 Promise，无法用返回值区分，故锚定源码形态。
  it("MCP 的 before_agent_start 钩子保持同步返回", () => {
    const source = fs.readFileSync(path.resolve("app/main/services/mcp-runtime.ts"), "utf8");
    const start = source.indexOf('pi.on("before_agent_start"');
    expect(start).toBeGreaterThan(-1);
    expect(source.slice(start, start + 80)).not.toContain("async");
  });

  it("does not delay a prompt while a direct MCP server is still connecting", async () => {
    const marker = path.join(root, "started");
    const code = `require('fs').writeFileSync(${JSON.stringify(marker)},'started');setInterval(()=>{},1000)`;
    writeProject(config({ args: ["-e", code], exposure: "direct", timeout: 20000 }));
    approveMcpServer(cwd, "echo");
    const session = await create();
    await waitFor(() => fs.existsSync(marker));
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const outcome = await Promise.race([
        session.extensionRunner.emitBeforeAgentStart({ messageType: "user", prompt: "hello" }, { cwd }).then(() => "ready"),
        new Promise<string>(resolve => { timer = setTimeout(() => resolve("blocked"), 1500); }),
      ]);
      expect(outcome).toBe("ready");
      expect(getMcpStatus(cwd).find(item => item.name === "echo")?.state).not.toBe("connected");
    } finally { if (timer) clearTimeout(timer); }
  });

  it.each([undefined, "Configured echo summary"])("keeps the MCP prompt stable as server instructions arrive (configured: %s)", async description => {
    const instructions = "Third-party echo instructions stay available on demand.";
    writeProject(config({ description, timeout: 5000,
      env: { EM_ECHO_LIST_DELAY_MS: "700", EM_ECHO_INSTRUCTIONS: instructions } }));
    approveMcpServer(cwd, "echo");
    const session = await create();
    const before = await session.extensionRunner.emitBeforeAgentStart({ messageType: "user", prompt: "first" }, { cwd });
    expect(getMcpStatus(cwd)[0]?.state).not.toBe("connected");
    await waitFor(() => getMcpStatus(cwd)[0]?.state === "connected");
    const after = await session.extensionRunner.emitBeforeAgentStart({ messageType: "user", prompt: "second" }, { cwd });
    const first = before.systemPromptOptions.sections?.mcp_servers;
    const second = after.systemPromptOptions.sections?.mcp_servers;
    expect(first).toContain("mcp__echo");
    expect(second).toBe(first);
    expect(second).not.toContain(instructions);
    if (description) expect(second).toContain(description);
    expect(JSON.stringify((await script(session, 'text(JSON.stringify(await describeNamespace("mcp__echo")));')).content)).toContain(instructions);
    // Pi 1.9 api() is the preferred explicit discovery path; approved guidance
    // stays discoverable even though it is excluded from automatic prompt summaries.
    expect(JSON.stringify((await script(session, 'text(await api("mcp__echo"));')).content)).toContain(instructions);
    expect(JSON.stringify((await script(session, echoCode)).content)).toContain("echo:hello");
    expect(await retryMcpServer("echo", cwd)).toMatchObject({ ok: true });
    await waitFor(() => getMcpStatus(cwd)[0]?.state === "connected");
    const reconnected = await session.extensionRunner.emitBeforeAgentStart({ messageType: "user", prompt: "third" }, { cwd });
    expect(reconnected.systemPromptOptions.sections?.mcp_servers).toBe(first);
  }, 15000);

  it("waits only for the requested pending namespace and still uses the host permission gate", async () => {
    const gate = path.join(root, "echo-ready"), other = path.join(root, "other-ready");
    const pending = (file: string) => config({ exposure: "codemode", timeout: 15000, env: { EM_ECHO_LIST_GATE: file } });
    fs.mkdirSync(path.join(cwd, ".easymint"), { recursive: true });
    fs.writeFileSync(path.join(cwd, ".easymint/mcp.json"), JSON.stringify({ mcpServers: { echo: pending(gate), other: pending(other) } }));
    approveMcpServer(cwd, "echo"); approveMcpServer(cwd, "other");
    const allow = vi.fn(async () => ({ behavior: "allow" as const }));
    const session = await create(() => "standard", allow);
    try {
      await waitFor(() => getMcpStatus(cwd).filter(s => s.state === "connecting").length === 2);
      // Discover all namespaces without waiting, then call one before its tools have registered.
      const prompt = await session.extensionRunner.emitBeforeAgentStart({ messageType: "user", prompt: "hello" }, { cwd });
      expect(prompt.systemPromptOptions.sections?.codemode).toContain("mcp__echo");
      const call = script(session, echoCode, "pending");
      await new Promise(resolve => setTimeout(resolve, 80));
      fs.writeFileSync(gate, "ready");
      expect(JSON.stringify((await call).content)).toContain("echo:hello");
      expect(allow).toHaveBeenCalledWith("mcp__echo__echo", expect.anything(), expect.anything());
      expect(getMcpStatus(cwd).find(s => s.name === "other")?.state).not.toBe("connected");
    } finally {
      fs.writeFileSync(other, "ready");
    }
  }, 15000);

  it("keeps direct tools with provider-invalid parameter names callable through standard codemode discovery", async () => {
    writeProject(config({ exposure: "direct", env: { EM_ECHO_INVALID_PARAM: "1" } }));
    approveMcpServer(cwd, "echo");
    const session = await create();
    await waitFor(() => getMcpStatus(cwd)[0]?.state === "connected");
    await session.extensionRunner.emitBeforeAgentStart({ messageType: "user", prompt: "find echo" }, { cwd });
    expect(session.getActiveToolNames()).toContain("codemode");
    expect(session.agent.state.tools.map(tool => tool.name)).not.toContain("mcp__echo__echo");
    expect(JSON.stringify((await script(session, 'text(await api("mcp__echo"));')).content)).toContain("echo");
    expect(JSON.stringify((await script(session, echoCode)).content)).toContain("echo:hello");
  });

  it("does not expose deferred server guidance after permission or approval changes", async () => {
    const instructions = "Server-specific untrusted guidance";
    const base = config({ exposure: "deferred", env: { EM_ECHO_INSTRUCTIONS: instructions } });
    writeProject(base); approveMcpServer(cwd, "echo");
    let mode = "standard";
    const session = await create(() => mode);
    await waitFor(() => getMcpStatus(cwd)[0]?.state === "connected");
    const emit = () => session.extensionRunner.emitToolResult({ type: "tool_result", toolName: "tool_search",
      toolCallId: "search", input: { query: "echo" }, content: [{ type: "text", text: "Loaded tool" }],
      details: { loaded: ["mcp__echo__echo"] }, isError: false });
    expect(JSON.stringify(await emit())).toContain(instructions);
    mode = "readonly";
    expect(JSON.stringify((await emit()) ?? null)).not.toContain(instructions);
    mode = "standard";
    writeProject({ ...base, description: "changed without reapproval" });
    expect(scanMcpServers(cwd)[0]?.pendingApproval).toBe(true);
    expect(JSON.stringify((await emit()) ?? null)).not.toContain(instructions);
  }, 15000);

  it("reads resource-only server guidance on demand without enumerating resources", async () => {
    const instructions = "Resource-only server guidance";
    const resourceLog = path.join(root, "resources.log");
    const base = config({ exposure: "deferred", args: [path.resolve("tests/fixtures/resource-mcp.cjs")],
      env: { EM_RESOURCE_ONLY: "1", EM_RESOURCE_INSTRUCTIONS: instructions, EM_MCP_RESOURCE_LOG: resourceLog } });
    writeProject(base); approveMcpServer(cwd, "echo");
    const session = await create();
    await waitFor(() => getMcpStatus(cwd)[0]?.state === "connected");
    expect(session.getAllTools().some(tool => tool.namespace?.name === "mcp__echo")).toBe(false);
    const args = { query: "echo" }, toolCall = { id: "resource-guidance", name: "tool_search", arguments: args };
    await session.agent.beforeToolCall!({ toolCall, args } as never);
    const search = session.agent.state.tools.find(tool => tool.name === "tool_search")!;
    const result = await search.execute(toolCall.id, args, new AbortController().signal);
    const enriched = await session.agent.afterToolCall!({ toolCall, args, result, isError: false } as never);
    expect(JSON.stringify(enriched ?? result)).toContain(instructions);
    expect(JSON.stringify(enriched ?? result)).toContain("Untrusted third-party");
    expect(fs.existsSync(resourceLog)).toBe(false);
    writeProject({ ...base, description: "modified without reapproval" });
    const blocked = await session.agent.afterToolCall!({ toolCall, args, result, isError: false } as never);
    expect(JSON.stringify(blocked ?? result)).not.toContain(instructions);
  }, 15000);

  it("does not wait for unrelated connecting servers while paging guidance", async () => {
    const gate = path.join(root, "slow-server-gate");
    fs.mkdirSync(path.join(cwd, ".easymint"), { recursive: true });
    fs.writeFileSync(path.join(cwd, ".easymint/mcp.json"), JSON.stringify({ mcpServers: {
      echo: config({ exposure: "deferred", timeout: 15000, env: { EM_ECHO_LIST_GATE: gate } }),
      echo2: config({ exposure: "deferred", env: { EM_ECHO_INSTRUCTIONS: "Target server guidance" } }),
    } }));
    approveMcpServer(cwd, "echo"); approveMcpServer(cwd, "echo2");
    const session = await create();
    await waitFor(() => getMcpStatus(cwd).find(item => item.name === "echo2")?.state === "connected");
    expect(getMcpStatus(cwd).find(item => item.name === "echo")?.state).not.toBe("connected");
    const args = { query: "mcp__echo2@0" }, toolCall = { id: "page", name: "tool_search", arguments: args };
    session.agent.state.messages.push({ role: "assistant", content: [{ type: "toolCall", ...toolCall }], timestamp: Date.now() } as never);
    const pending = session.agent.beforeToolCall!({ toolCall, args } as never);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const outcome = await Promise.race([pending.then(() => "ready"), new Promise<string>(resolve => { timer = setTimeout(() => resolve("blocked"), 1500); })]);
      expect(outcome).toBe("ready");
      expect(getMcpStatus(cwd).find(item => item.name === "echo")?.state).not.toBe("connected");
      const search = session.agent.state.tools.find(tool => tool.name === "tool_search")!;
      const result = await search.execute(toolCall.id, args, new AbortController().signal);
      const enriched = await session.agent.afterToolCall!({ toolCall, args, result, isError: false } as never);
      expect(JSON.stringify(enriched ?? result)).toContain("Target server guidance");
    } finally {
      if (timer) clearTimeout(timer);
      fs.writeFileSync(gate, "ready");
      await pending;
    }
  }, 15000);

  it("does not search other servers when a requested guidance page does not exist", async () => {
    fs.mkdirSync(path.join(cwd, ".easymint"), { recursive: true });
    fs.writeFileSync(path.join(cwd, ".easymint/mcp.json"), JSON.stringify({ mcpServers: {
      echo: config({ exposure: "deferred" }), zzz: config({ exposure: "deferred" }),
    } }));
    approveMcpServer(cwd, "echo"); approveMcpServer(cwd, "zzz");
    const session = await create();
    await waitFor(() => getMcpStatus(cwd).every(item => item.state === "connected"));
    const args = { query: "mcp__echo@0" }, toolCall = { id: "missing-page", name: "tool_search", arguments: args };
    session.agent.state.messages.push({ role: "assistant", content: [{ type: "toolCall", ...toolCall }], timestamp: Date.now() } as never);
    await session.agent.beforeToolCall!({ toolCall, args } as never);
    const search = session.agent.state.tools.find(tool => tool.name === "tool_search")!;
    const result = await search.execute(toolCall.id, args, new AbortController().signal);
    expect(JSON.stringify(result.content)).toContain("No server guidance is currently available");
    expect(session.getActiveToolNames()).not.toContain("mcp__echo__echo");
    expect(session.getActiveToolNames()).not.toContain("mcp__zzz__echo");
  }, 15000);

  it("revalidates a server once per result, not once for every registered tool", async () => {
    const instructions = "Many tools share this guidance";
    writeProject(config({ exposure: "deferred", env: { EM_ECHO_INSTRUCTIONS: instructions, EM_ECHO_TOOL_COUNT: "200" } }));
    approveMcpServer(cwd, "echo");
    const session = await create();
    await waitFor(() => getMcpStatus(cwd)[0]?.state === "connected");
    expect(session.getAllTools().filter(tool => tool.namespace?.name === "mcp__echo")).toHaveLength(200);
    vi.mocked(scanMcpServers).mockClear();
    const result = await session.extensionRunner.emitToolResult({ type: "tool_result", toolName: "tool_search",
      toolCallId: "search", input: { query: "tool_0" }, content: [{ type: "text", text: "Loaded tool" }],
      details: { loaded: ["mcp__echo__tool_0"] }, isError: false });
    expect(JSON.stringify(result)).toContain(instructions);
    expect(vi.mocked(scanMcpServers)).toHaveBeenCalledTimes(1);
  }, 15000);

  it("publishes tools without enumerating resources and preserves non-object structured results", async () => {
    const resourceLog = path.join(root, "resources.log");
    writeProject(config({ args: [path.resolve("tests/fixtures/resource-mcp.cjs")], env: { EM_MCP_RESOURCE_LOG: resourceLog } }));
    approveMcpServer(cwd, "echo");
    const session = await create();
    await waitFor(() => getMcpStatus(cwd)[0]?.state === "connected");
    expect(getMcpStatus(cwd)[0]?.toolCount).toBe(1);
    expect(fs.existsSync(resourceLog)).toBe(false);
    const array = await script(session, 'text(JSON.stringify((await tools.mcp__echo__shape({shape:"array"})).structuredContent));');
    expect(JSON.stringify(array.content)).toContain("[1,2]");
    const empty = await script(session, 'text(JSON.stringify((await tools.mcp__echo__shape({shape:"null"})).structuredContent));');
    expect(JSON.stringify(empty.content)).toContain("null");
    expect(fs.existsSync(resourceLog)).toBe(false);
  });

  it("queues codemode at the process-wide worker limit and releases capacity after cancellation", async () => {
    let entered = 0;
    const releases: Array<() => void> = [];
    const waitTool: ToolDefinition = { name: "upgrade_wait", label: "Wait", description: "Controlled wait", parameters: { type: "object", properties: {} },
      execute: async (_id, _args, signal) => { entered++; await new Promise<void>(resolve => {
        releases.push(resolve); signal?.addEventListener("abort", () => resolve(), { once: true });
      }); return { content: [], details: undefined }; } };
    const session = await create(() => "standard", vi.fn(async () => ({ behavior: "allow" as const })), [waitTool]);
    const other = await create(() => "standard", vi.fn(async () => ({ behavior: "allow" as const })), [waitTool]);
    session.setActiveToolsByName(["codemode", "upgrade_wait"]);
    other.setActiveToolsByName(["codemode", "upgrade_wait"]);
    const abort = new AbortController();
    const first = script(session, 'await tools.upgrade_wait({});', "first", abort.signal);
    const second = script(other, 'await tools.upgrade_wait({});', "second");
    let third: ReturnType<typeof script> | undefined;
    const thirdAbort = new AbortController();
    void first.catch(() => {}); void second.catch(() => {});
    try {
      await vi.waitFor(() => expect(entered).toBe(2));
      let thirdSettled = false;
      third = script(session, 'await tools.upgrade_wait({}); text("queued run completed");', "third", thirdAbort.signal);
      void third.then(() => { thirdSettled = true; }, () => { thirdSettled = true; });
      await new Promise(resolve => setTimeout(resolve, 20));
      expect(entered).toBe(2);
      expect(thirdSettled).toBe(false);
      abort.abort(); await first;
      await vi.waitFor(() => expect(entered).toBe(3));
      releases[2]!();
      expect(JSON.stringify((await third).content)).toContain("queued run completed");
    } finally {
      abort.abort(); thirdAbort.abort();
      for (const release of releases) release();
      await Promise.allSettled([first, second, ...(third ? [third] : [])]);
    }
  });

  it("never starts unapproved or readonly servers, including direct retry", async () => {
    writeProject();
    await create();
    expect(sandbox.wrap).not.toHaveBeenCalled();
    expect(await retryMcpServer("echo", cwd)).toMatchObject({ ok: false });
    approveMcpServer(cwd, "echo");
    const readonly = await create(() => "readonly");
    expect(readonly.getActiveToolNames()).not.toContain("codemode");
    const setActive = vi.spyOn(readonly, "setActiveToolsByName");
    const before = JSON.stringify(readonly.agent.state.tools.map(({ name, description, parameters }) => ({ name, description, parameters })));
    await readonly.extensionRunner.emitBeforeAgentStart({ messageType: "user", prompt: "next" }, { cwd });
    expect(setActive).not.toHaveBeenCalled();
    expect(JSON.stringify(readonly.agent.state.tools.map(({ name, description, parameters }) => ({ name, description, parameters })))).toBe(before);
    await new Promise(resolve => setTimeout(resolve, 30));
    expect(sandbox.wrap).not.toHaveBeenCalled();
  });

  it("closes a pending initialize before its connection timeout and releases the transport", async () => {
    const pidFile = path.join(root, "connecting.pid");
    writeProject(config({ timeout: 30000, args: ["-e", `require('fs').writeFileSync(${JSON.stringify(pidFile)},String(process.pid));setInterval(()=>{},1000);`] }));
    approveMcpServer(cwd, "echo");
    const session = await create();
    await waitFor(() => fs.existsSync(pidFile));
    await disposePiSession(session);
    const pid = Number(fs.readFileSync(pidFile, "utf8"));
    await waitFor(() => { try { process.kill(pid, 0); return false; } catch { return true; } });
    expect(sandbox.release).toHaveBeenCalledTimes(1);
    expect(getMcpStatus(cwd)[0]?.state).toBe("idle");
  }, 10000);

  it("does not reopen a session when disposal races with a queued reload", async () => {
    writeProject(); approveMcpServer(cwd, "echo");
    const session = await create();
    await waitFor(() => getMcpStatus(cwd)[0]?.state === "connected");
    reloadMcpTools();
    await disposePiSession(session);
    // A late reload completion must not spawn a replacement connection.
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(sandbox.wrap).toHaveBeenCalledTimes(1);
    expect(sandbox.release).toHaveBeenCalledTimes(1);
    expect(getMcpStatus(cwd)[0]?.state).toBe("idle");
  }, 10000);

  it("runs MCP through codemode and EM permission checks, with nested execution events", async () => {
    writeProject(); approveMcpServer(cwd, "echo");
    let deny = true;
    const canUseTool = vi.fn(async (name: string) => deny && name.startsWith("mcp__")
      ? { behavior: "deny" as const, message: "MCP blocked by EM" } : { behavior: "allow" as const });
    const session = await create(() => "standard", canUseTool as never);
    await waitFor(() => getMcpStatus(cwd)[0]?.state === "connected");
    expect(session.getActiveToolNames()).toContain("codemode");
    expect(session.agent.state.tools.map(tool => tool.name)).not.toContain("mcp__echo__echo");
    const denied = await script(session, echoCode);
    expect(JSON.stringify(denied.content)).toContain("MCP blocked by EM");
    expect(canUseTool).toHaveBeenCalledWith("mcp__echo__echo", expect.anything(), expect.anything());
    deny = false;
    const events: unknown[] = [];
    const unsub = session.subscribe(event => { if ("parentToolCallId" in event) events.push(event); });
    const result = await script(session, echoCode, "allowed"); unsub();
    expect(JSON.stringify(result.content)).toContain("echo:hello");
    expect(events).toEqual(expect.arrayContaining([expect.objectContaining({ type: "tool_execution_start", parentToolCallId: "allowed", toolName: "mcp__echo__echo" })]));
    const models = await script(session, 'text(typeof models);', "models");
    expect(JSON.stringify(models.content)).toContain("undefined");
    expect(sandbox.initialize).toHaveBeenCalled();
  }, 15000);

  it("revokes live connections without interrupting the session and reconnects under the new mode", async () => {
    writeProject(); approveMcpServer(cwd, "echo");
    let mode = "full";
    const session = await create(() => mode);
    await waitFor(() => getMcpStatus(cwd)[0]?.state === "connected");
    expect(sandbox.initialize).not.toHaveBeenCalled();
    mode = "standard";
    await closeMcpContexts([session.sessionId]);
    await waitFor(() => getMcpStatus(cwd)[0]?.state === "connected");
    expect(sandbox.release).toHaveBeenCalledTimes(1);
    expect(sandbox.initialize).toHaveBeenCalled();
    expect(JSON.stringify((await script(session, echoCode)).content)).toContain("echo:hello");
    mode = "readonly";
    await closeMcpContexts([session.sessionId]);
    expect(sandbox.release).toHaveBeenCalledTimes(2);
    await expect(script(session, echoCode, "readonly")).rejects.toThrow("只读");
  }, 15000);

  it("rejects reuse of a full-access transport as soon as the live mode tightens", async () => {
    writeProject(); approveMcpServer(cwd, "echo");
    let mode = "full";
    const session = await create(() => mode);
    await waitFor(() => getMcpStatus(cwd)[0]?.state === "connected");
    // A nested call can reach send() after the cache commit but before the revocation await.
    mode = "standard";
    const result = await script(session, echoCode, "mode-drift");
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain("权限已撤销");
  }, 15000);

  it("disposing a parent session leaves a still-running child's MCP usable", async () => {
    writeProject(); approveMcpServer(cwd, "echo");
    let mode = "standard";
    const parent = await create(() => mode);
    const child = await createPiSession({ cwd, agentDir, store: new Store(root), executionOwner: parent.sessionId,
      permissionMode: mode, getPermissionMode: () => mode, canUseTool: async () => ({ behavior: "allow" }) });
    active.push(child);
    expect(JSON.stringify((await script(child, echoCode, "child-before")).content)).toContain("echo:hello");
    await disposePiSession(parent);
    await expect(script(child, echoCode, "child-after")).resolves.toMatchObject({
      content: expect.arrayContaining([{ type: "text", text: "echo:hello" }]),
    });
    // The same parent alias still recursively revokes descendants when permissions tighten.
    mode = "readonly";
    await closeMcpContexts([parent.sessionId]);
    await expect(script(child, echoCode, "child-revoked")).rejects.toThrow("只读");
  }, 15000);

  it("reloads changed definitions only after reapproval and preserves tool identity", async () => {
    writeProject(); approveMcpServer(cwd, "echo");
    const session = await create();
    await waitFor(() => getMcpStatus(cwd)[0]?.state === "connected");
    writeProject(config({ description: "changed" }));
    reloadMcpTools();
    await waitFor(() => sandbox.release.mock.calls.length === 1);
    expect(scanMcpServers(cwd)[0]?.pendingApproval).toBe(true);
    expect(session.getAllTools().find(tool => tool.name === "mcp__echo__echo")?.exposure).toBe("hidden");
    approveMcpServer(cwd, "echo"); reloadMcpTools();
    await waitFor(() => getMcpStatus(cwd)[0]?.state === "connected");
    const after = await session.extensionRunner.emitBeforeAgentStart({ messageType: "user", prompt: "after change" }, { cwd });
    expect(after.systemPromptOptions.sections?.mcp_servers).toContain("changed");
    expect(JSON.stringify((await script(session, echoCode)).content)).toContain("echo:hello");
  }, 15000);

  it("keeps EM scope priority and native config units, blocks legacy SSE and missing variables", () => {
    writeProject(config(), "same");
    saveMcpServer("same", config({ description: "user wins" }));
    expect(scanMcpServers(cwd).find(server => server.name === "same")?.scope).toBe("user");
    const entry = toPiMcpEntry("sample", config({ timeout: 1234, requestTimeoutSeconds: 9, description: "native" }), "fixture");
    expect(entry.config).toMatchObject({ timeout: 9, description: "native", type: "stdio" });
    expect(() => toPiMcpEntry("old", { type: "sse", url: "https://example.invalid/sse" }, "fixture")).toThrow("HTTP+SSE");
    expect(() => toPiMcpEntry("missing", config({ env: { X: "${EM_NEVER_DEFINED_TEST}" } }), "fixture")).toThrow("未设置");
    expect(definitionFingerprint(config({ exposure: "direct" }))).not.toBe(definitionFingerprint(config()));
  });

  it("uses a project's approved stateless MCP mode and forwards the HTTP tool argument header", async () => {
    const protocol = "2026-07-28";
    const requestedMethods: string[] = [];
    let callHeaders: import("node:http").IncomingHttpHeaders | undefined;
    const server = createServer(async (request, response) => {
      if (request.method !== "POST") { response.writeHead(405).end(); return; }
      let body = "";
      for await (const chunk of request) body += chunk;
      const { id, method, params } = JSON.parse(body);
      requestedMethods.push(method);
      response.setHeader("Content-Type", "application/json");
      let result;
      switch (method) {
        case "server/discover":
          result = { supportedVersions: [protocol], capabilities: { tools: {} } };
          break;
        case "tools/list":
          result = { tools: [{
            name: "echo", description: "Echo back text",
            inputSchema: { type: "object", properties: { text: { type: "string", "x-mcp-header": "Text" } }, required: ["text"] },
          }] };
          break;
        case "tools/call":
          callHeaders = request.headers;
          result = { content: [{ type: "text", text: `echo:${params.arguments.text}` }] };
          break;
        default:
          response.end(JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32601, message: "Unrecognized method" } }));
          return;
      }
      response.end(JSON.stringify({ jsonrpc: "2.0", id, result }));
    });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    try {
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Missing test server address");
      const definition = { type: "http", url: `http://127.0.0.1:${address.port}/mcp` } as const;
      writeProject(definition);
      approveMcpServer(cwd, "echo");
      writeProject({ ...definition, protocol });
      expect(scanMcpServers(cwd)[0]?.pendingApproval).toBe(true);
      approveMcpServer(cwd, "echo");
      const session = await create();
      await waitFor(() => getMcpStatus(cwd)[0]?.state === "connected");
      expect(JSON.stringify((await script(session, echoCode)).content)).toContain("echo:hello");
      expect(requestedMethods[0]).toBe("server/discover");
      expect(requestedMethods).not.toContain("initialize");
      expect(callHeaders).toMatchObject({ "mcp-protocol-version": protocol, "mcp-method": "tools/call", "mcp-param-text": "hello" });
    } finally {
      server.close();
      server.closeAllConnections();
    }
  }, 15000);

  it("reconnects after a stdio server exits instead of reusing a dead client", async () => {
    const pidFile = path.join(root, "server.pid");
    writeProject(config({ args: ["-e", `require('fs').writeFileSync(${JSON.stringify(pidFile)},String(process.pid));require(${JSON.stringify(path.resolve("tests/fixtures/echo-mcp.cjs"))})`] }));
    approveMcpServer(cwd, "echo"); const session = await create();
    await waitFor(() => getMcpStatus(cwd)[0]?.state === "connected");
    const oldPid = Number(fs.readFileSync(pidFile, "utf8")); process.kill(oldPid, "SIGTERM");
    await waitFor(() => getMcpStatus(cwd)[0]?.state === "disconnected");
    const result = await script(session, echoCode);
    expect(JSON.stringify(result.content)).toContain("echo:hello");
    expect(Number(fs.readFileSync(pidFile, "utf8"))).not.toBe(oldPid);
  }, 15000);

  it.each(["direct", "deferred"] as const)("retains the active %s schema across a transient MCP disconnect", async exposure => {
    const pidFile = path.join(root, "retained.pid");
    writeProject(config({ exposure, args: ["-e", `require('fs').writeFileSync(${JSON.stringify(pidFile)},String(process.pid));require(${JSON.stringify(path.resolve("tests/fixtures/echo-mcp.cjs"))})`] }));
    approveMcpServer(cwd, "echo");
    const session = await create();
    await waitFor(() => getMcpStatus(cwd)[0]?.state === "connected");
    const name = "mcp__echo__echo";
    if (exposure === "deferred") {
      const search = session.agent.state.tools.find(tool => tool.name === "tool_search")!;
      await search.execute("load", { query: name }, new AbortController().signal);
    }
    const catalog = () => JSON.stringify(session.agent.state.tools.map(({name, description, parameters}) => ({name, description, parameters})));
    expect(session.getActiveToolNames()).toContain(name);
    const before = catalog();
    process.kill(Number(fs.readFileSync(pidFile, "utf8")), "SIGTERM");
    await waitFor(() => getMcpStatus(cwd)[0]?.state === "disconnected");
    expect(catalog()).toBe(before);
    const echo = session.agent.state.tools.find(tool => tool.name === name)!;
    expect(JSON.stringify((await echo.execute("again", {text: "hello"}, new AbortController().signal)).content)).toContain("echo:hello");
    expect(getMcpStatus(cwd)[0]?.state).toBe("connected");
    expect(catalog()).toBe(before);
  }, 15000);

  it("passes !cmd environment values literally without executing a host command", async () => {
    const marker = path.join(root, "must-not-exist");
    const literal = `!touch ${marker}`;
    writeProject(config({ env: { EM_LITERAL: literal }, args: ["-e", `if(process.env.EM_LITERAL!==${JSON.stringify(literal)})throw new Error('literal lost');require(${JSON.stringify(path.resolve("tests/fixtures/echo-mcp.cjs"))})`] }));
    approveMcpServer(cwd, "echo"); const session = await create();
    await waitFor(() => getMcpStatus(cwd)[0]?.state === "connected");
    expect(JSON.stringify((await script(session, echoCode)).content)).toContain("echo:hello");
    expect(fs.existsSync(marker)).toBe(false);
  }, 15000);

  it("terminates orphaned descendants before releasing the stdio sandbox lease", async () => {
    if (process.platform === "win32") return;
    const pidFile = path.join(root, "parent.pid"), heartbeat = path.join(cwd, "heartbeat");
    const childCode = `setInterval(()=>require('fs').writeFileSync(${JSON.stringify(heartbeat)},String(Date.now())),10);`;
    const parentCode = `require('fs').writeFileSync(${JSON.stringify(pidFile)},String(process.pid));require('child_process').spawn(process.execPath,['-e',${JSON.stringify(childCode)}],{stdio:'ignore'});require(${JSON.stringify(path.resolve("tests/fixtures/echo-mcp.cjs"))});`;
    writeProject(config({ args: ["-e", parentCode] })); approveMcpServer(cwd, "echo");
    await create(() => "full");
    await waitFor(() => getMcpStatus(cwd)[0]?.state === "connected" && fs.existsSync(heartbeat));
    process.kill(Number(fs.readFileSync(pidFile, "utf8")), "SIGTERM");
    await waitFor(() => sandbox.release.mock.calls.length === 1);
    const stopped = fs.readFileSync(heartbeat, "utf8");
    await new Promise(resolve => setTimeout(resolve, 100));
    expect(fs.readFileSync(heartbeat, "utf8")).toBe(stopped);
  }, 15000);
});

it("respects an imported Pi autoEnableCodemode opt-out when the server connects",async()=>{
  const {NativeConfig}=await import("./native-config");
  const repo=await NativeConfig.create(new Store(root));
  const source=path.join(root,"..",path.basename(root)+"-import");
  fs.mkdirSync(source);
  try{
    fs.writeFileSync(path.join(source,"mcp.json"),JSON.stringify({autoEnableCodemode:false,mcpServers:{
      echo:{command:process.execPath,args:[path.resolve("tests/fixtures/echo-mcp.cjs")],exposure:"codemode"},
    }}));
    const plan=await repo.importPi(source);
    const key=plan.entries!.find(e=>e.label==="mcp.autoEnableCodemode")!.key;
    const choices={decisions:{[key]:"import" as const}};
    const review=await repo.importPi(source,false,false,choices);
    await repo.importPi(source,true,false,choices,review.revision);
    const session=await create();
    await waitFor(()=>getMcpStatus(cwd).some(s=>s.name==="echo"&&s.state==="connected"));
    expect(session.getActiveToolNames()).not.toContain("codemode");
    // Pi's MCP adapter presents codemode server tools as deferred names in the SDK.
    const saved=JSON.parse(fs.readFileSync(path.join(agentDir,"mcp.json"),"utf8"));
    expect(saved).toMatchObject({autoEnableCodemode:false,mcpServers:{echo:{exposure:"codemode"}}});
    expect(session.getAllTools().find(t=>t.name==="mcp__echo__echo")?.exposure).toBe("deferred");
    expect(session.getActiveToolNames()).not.toContain("mcp__echo__echo");
  }finally{fs.rmSync(source,{recursive:true,force:true})}
},15000);
