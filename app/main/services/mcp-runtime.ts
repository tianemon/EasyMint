import path from "node:path";
import { randomUUID } from "node:crypto";
import type { ExtensionAPI, InlineExtension, LoadedMcpConfig, McpHostController, McpHostStatus, McpServerEntry, ToolDefinition, ToolInfo } from "@earendil-works/pi-coding-agent";
import { scanMcpServers, getMcpServerConfig, expandServerConfig, definitionFingerprint, getMcpConfigPath, validateMcpServer, type McpServerConfig, type McpServerStatus } from "./mcp-service";
import { normalizePermissionMode, type PermissionMode } from "./permission/execution-context";
import { ProtectedMcpTransport } from "./mcp-transport";
import { EncryptedMcpAuthBackend } from "./mcp-auth-store";
import { emAgentDir } from "../utils/paths";
import { createPiExtensionUi } from "./pi-extension-ui";
import { mcpSearchGuidance, type McpResourceGuidance } from "./mcp-tool-search";

interface SessionMcp {
  manager: object;
  project: string;
  owners: Set<string>;
  mode: () => PermissionMode;
  controller?: McpHostController;
  statuses: (McpHostStatus & Pick<McpServerStatus, "browserCompatibility">)[];
  disposed: boolean;
}
const sessions = new Set<SessionMcp>();
const probeStatuses = new Map<string, McpServerStatus>();
const redact = (value: string) => value.replace(/(authorization|token|secret|key|password|bearer)\s*[:=]\s*\S+/gi, "$1=***");
const scopeKey = (project: string | undefined, name: string) => `${project ? path.resolve(project) : "global"}::${name}`;
type SignInPrompt = Parameters<typeof import("@earendil-works/pi-coding-agent").signInMcpServer>[0]["prompt"];
const signIns = new Map<string, { abort: AbortController; promise: Promise<{ ok: boolean; error?: string }> }>();
// CodeGraph may catch up its index before answering initialize. Explicit user timeouts win.
export function mcpConnectTimeout(name: string, cfg: McpServerConfig): number {
  return cfg.timeout ?? (name === "codegraph" || /^(codegraph|codegraph\.cmd)$/i.test(cfg.command ?? "") ? 30000 : 8000);
}
function accountKey(name: string, projectPath?: string): string {
  const manifest = scanMcpServers(projectPath).find(server => server.name === name);
  const cfg = manifest && getMcpServerConfig(name, { projectPath, scope: manifest.scope });
  return `${emAgentDir()}::${name.replace(/-/g, "_")}::${cfg?.url ?? ""}`;
}

/** Only accept fields supported by EM. Values handed to the transport are already literals.
 * timeout is the legacy millisecond CONNECT timeout; requestTimeoutSeconds is independent. */
export function toPiMcpEntry(name: string, raw: McpServerConfig, source: string): McpServerEntry {
  const valid = validateMcpServer(name, raw);
  if (!valid.ok) throw new Error(valid.error);
  const { cfg, missing } = expandServerConfig(raw);
  if (missing.length) throw new Error(`未设置环境变量：${missing.join(", ")}`);
  const common = {
    description: cfg.description,
    exposure: cfg.exposure,
    toolExposure: cfg.toolExposure,
    timeout: cfg.requestTimeoutSeconds,
    protocol: cfg.protocol,
  };
  return {
    name, source, scope: "global",
    config: cfg.type === "stdio"
      ? { ...common, type: "stdio", command: cfg.command!, args: cfg.args, env: cfg.env, cwd: cfg.cwd }
      : { ...common, type: "http", url: cfg.url!, headers: cfg.headers,
          ...(cfg.oauth ? { oauth: { callbackPort: cfg.callbackPort ?? 31173, clientName: "EasyMint" } } : {}) },
  };
}

function configSource(scope: string, project: string): string {
  return scope === "user" ? getMcpConfigPath() : path.join(project, scope === "project" ? ".easymint/mcp.json" : ".mcp.json");
}

export async function createMcpSessionExtensions(options: {
  cwd: string; agentDir: string; owner: string; sessionId: string; manager: object; getMode: () => string | undefined;
}): Promise<InlineExtension[]> {
  // Pi packages are ESM-only; keep their runtime imports dynamic in the CJS main bundle.
  const [sdk, { mcpNamespace }] = await Promise.all([
    import("@earendil-works/pi-coding-agent"), import("@earendil-works/pi-mcp"),
  ]);
  const record: SessionMcp = { manager: options.manager, project: path.resolve(options.cwd), owners: new Set([options.owner, options.sessionId]),
    mode: () => record.disposed ? "readonly" : normalizePermissionMode(options.getMode()), statuses: [], disposed: false };
  const rawDefinitions = new Map<string, { fingerprint: string; source: string; timeout: number }>();
  const transports = new Map<string, ProtectedMcpTransport>();
  const configSignature = () => JSON.stringify([record.mode(), scanMcpServers(record.project).map(server => {
    const raw = getMcpServerConfig(server.name, { projectPath: record.project, scope: server.scope });
    return [server.name, server.scope, server.enabled, server.pendingApproval, raw && definitionFingerprint(raw)];
  })]);
  let loadedSignature: string;
  const credentials = new sdk.McpOAuthCredentialStore(
    new EncryptedMcpAuthBackend(path.join(options.agentDir, "mcp-auth-v2.json")),
    path.join(options.agentDir, "mcp-auth-refresh-locks"),
  );
  const loadConfig = (): LoadedMcpConfig => {
    loadedSignature = configSignature();
    const loaded: LoadedMcpConfig = { servers: [], errors: [] };
    rawDefinitions.clear();
    if (record.disposed || record.mode() === "readonly") return loaded;
    const namespaces = new Set<string>();
    for (const manifest of scanMcpServers(record.project)) {
      if (manifest.pendingApproval || !manifest.enabled) continue;
      const raw = getMcpServerConfig(manifest.name, { projectPath: record.project, scope: manifest.scope });
      if (!raw) continue;
      try {
        const source = configSource(manifest.scope, record.project);
        const entry = toPiMcpEntry(manifest.name, raw, source);
        const namespace = manifest.name.replace(/-/g, "_");
        if (namespaces.has(namespace)) throw new Error("服务器名称规范化后冲突，请重命名其中一个服务器");
        namespaces.add(namespace);
        rawDefinitions.set(manifest.name, { fingerprint: definitionFingerprint(raw), source, timeout: mcpConnectTimeout(manifest.name, raw) });
        loaded.servers.push(entry);
      } catch (error) { loaded.errors.push(`${manifest.name}: ${redact((error as Error).message)}`); }
    }
    return loaded;
  };
  const validateCurrent = (name: string) => {
    const manifest = scanMcpServers(record.project).find(server => server.name === name);
    const raw = manifest && getMcpServerConfig(name, { projectPath: record.project, scope: manifest.scope });
    const loaded = rawDefinitions.get(name);
    if (!manifest?.enabled || manifest.pendingApproval || !raw || !loaded
      || configSource(manifest.scope, record.project) !== loaded.source || definitionFingerprint(raw) !== loaded.fingerprint) {
      throw new Error(`MCP 服务器「${name}」的配置或审批已变化`);
    }
  };
  const trustedTools = new Set<string>();
  let searchApi: ExtensionAPI | undefined;
  const searchContext = (pi: ExtensionAPI, query: string) => {
    const servers = record.controller?.serverGuidance() ?? [];
    const byName = new Map(servers.map(server => [server.name, server]));
    const approvals = new Map<string, boolean>();
    const allowServer = (name: string): boolean => {
      if (record.disposed || record.mode() === "readonly") return false;
      if (approvals.has(name)) return approvals.get(name)!;
      const server = byName.get(name);
      let allowed = false;
      if (server?.scope === "extension") allowed = record.mode() === "full";
      else if (server && rawDefinitions.has(name)) {
        try { validateCurrent(name); allowed = true; } catch { /* stale or unapproved */ }
      }
      approvals.set(name, allowed);
      return allowed;
    };
    const allowTool = (tool: ToolInfo): boolean => {
      const server = tool.namespace?.aliases?.[0];
      return !!server && trustedTools.has(tool.name) && allowServer(server);
    };
    const base = query.trim().replace(/@\d+$/, "").toLowerCase();
    const target = servers.find(server => mcpNamespace(server.name).toLowerCase() === base)
      ?? servers.find(server => server.name.toLowerCase() === base);
    const resources: McpResourceGuidance[] = target && target.hasResources && target.exposure !== "hidden"
      && target.instructions?.trim() && allowServer(target.name)
      ? [{ name: mcpNamespace(target.name), aliases: [target.name], instructions: target.instructions }] : [];
    return { tools: pi.getAllTools(), target, resources, allowTool, allowServer };
  };
  const guidanceOnlyServer = (pi: ExtensionAPI, input: Record<string, unknown>): string | undefined => {
    const query = typeof input.query === "string" ? input.query.trim() : "";
    const validLimit = input.limit === undefined || (typeof input.limit === "number" && Number.isInteger(input.limit) && input.limit > 0);
    if (!query || !validLimit) return;
    const state = searchContext(pi, query);
    if (!state.target || !state.allowServer(state.target.name)) return;
    if (/@\d+$/.test(query)) return state.target.name;
    const namespace = mcpNamespace(state.target.name).toLowerCase();
    const requested = state.tools.filter(tool => tool.namespace?.name.toLowerCase() === namespace
      && (tool.exposure === "deferred" || tool.exposure === "codemode") && state.allowTool(tool));
    const active = new Set(pi.getActiveTools());
    if ((requested.length > 0 && requested.every(tool => active.has(tool.name)))
      || (requested.length === 0 && state.resources.length > 0)) return state.target.name;
  };
  const mcpFactory = sdk.createMcpExtension({
    loadConfig,
    credentials,
    // Third-party instructions remain available through describeNamespace, but do not
    // mutate the cached system prefix when a server connects after the first prompt.
    includeServerInstructionsInSummary: false,
    toolSearchGuidanceServer: input => {
      if (!searchApi) return;
      try { return guidanceOnlyServer(searchApi, input); } catch { return; }
    },
    // Tool discovery continues in the background; a slow direct MCP must not stall chat.
    startupWaitMs: 0,
    logPath: path.join(options.agentDir, "mcp.log"),
    connectTimeoutMs: entry => rawDefinitions.get(entry.name)?.timeout ?? 8000,
    createTransport: (entry, cwd, authProvider) => {
      const transport = new ProtectedMcpTransport({
        entry, cwd, authProvider, owner: options.sessionId, mode: record.mode,
        validate: () => {
          if (entry.scope === "extension") {
            if (record.mode() !== "full") throw new Error("扩展注册的 MCP 仅在完全访问模式可用");
          } else validateCurrent(entry.name);
        },
      });
      transports.set(entry.name, transport);
      return transport;
    },
    openUrl: url => { void import("electron").then(({ shell }) => shell.openExternal(url)); },
    onStatus: statuses => {
      const next = statuses.map(status => ({
        ...status,
        ...(status.state === "connected" && transports.get(status.name)?.browserCompatibility ? { browserCompatibility: true } : {}),
        error: status.error && redact(status.error),
      }));
      for (const status of next) {
        const prior = record.statuses.find(item => item.name === status.name);
        if (status.state === "failed" && (prior?.state !== status.state || prior.error !== status.error)) {
          console.warn(`[mcp] ${status.name} 连接失败：${status.error ?? "未知原因"}`);
        }
      }
      record.statuses = next;
    },
    onController: controller => { record.controller = controller; },
    updateConfig: () => { throw new Error("请通过 EasyMint 设置页修改 MCP 配置"); },
  });
  // Track names registered by the trusted factories, rather than trusting arbitrary mcp__ names.
  const wrapFactory = (factory: (pi: ExtensionAPI) => void, describeSearch = false) => (pi: ExtensionAPI) => {
    const facade = Object.create(pi) as ExtensionAPI;
    facade.registerTool = definition => {
      trustedTools.add(definition.name);
      if (!describeSearch || definition.name !== "tool_search") { pi.registerTool(definition); return; }
      // This factory is Pi's tool_search; its result details are { loaded: string[] }.
      const search = definition as unknown as ToolDefinition;
      pi.registerTool({ ...search,
        description: `${search.description}\nTo read MCP server guidance, search its exact server name; use the returned nextQuery to read further parts.`,
        execute: async (...args) => {
          const input = args[1] as Record<string, unknown>;
          const query = typeof input.query === "string" ? input.query : "";
          const state = searchContext(pi, query);
          // Do not run BM25 for a guidance-only request; it could activate unrelated tools.
          if (guidanceOnlyServer(pi, input)) {
            const guidance = mcpSearchGuidance(state.tools, [], query, state.allowTool, state.resources);
            return { content: [{ type: "text" as const, text: guidance ? "Server guidance follows." : "No server guidance is currently available." }], details: { loaded: [] } };
          }
          return search.execute(...args);
        },
      });
    };
    if (describeSearch) searchApi = pi;
    factory(facade);
  };
  return [
    { name: "easymint-mcp", hidden: true, factory: pi => {
      sessions.add(record);
      /** 后台自愈冷却：工具是可选能力，不能因为一条消息就 await 一次 30s 的连接超时。 */
      const retryCooldownMs = 60_000;
      let lastMcpRetryAt = 0;
      // 这个钩子在 SDK 里是串行 await 的（extensions/runner.js），必须同步返回。
      // 配置变更由设置页的 reloadMcpTools() 显式刷新；这里只做后台自愈，失败只留主进程日志。
      pi.on("before_agent_start", () => {
        const now = Date.now();
        if (now - lastMcpRetryAt < retryCooldownMs) return;
        if (record.disposed || record.mode() === "readonly") return;
        if (loadedSignature !== configSignature()) {
          lastMcpRetryAt = now;
          void record.controller?.reload().catch(error => console.warn("[mcp] 配置重载失败", redact(String(error))));
          return;
        }
        const failed = record.statuses.filter(status => status.state === "failed");
        if (failed.length === 0) return;
        lastMcpRetryAt = now;
        // 后台自愈不能在会话关闭后继续拉起可选工具：每个 server 发起前再检查一次。
        void Promise.allSettled(failed.map(async (status) => {
          if (record.disposed || record.mode() === "readonly") return;
          await record.controller?.reconnect(status.name);
        }));
      });
      wrapFactory(mcpFactory)(pi);
      pi.on("session_shutdown", () => { record.disposed = true; sessions.delete(record); });
    } },
    { name: "easymint-codemode", hidden: true, factory: wrapFactory(sdk.createCodemodeExtension({ models: false })) },
    { name: "easymint-tool-search", hidden: true, factory: wrapFactory(sdk.createToolSearchExtension(), true) },
    { name: "easymint-mcp-identity", hidden: true, factory: pi => {
      const restrictReadonly = () => {
        if (record.mode() !== "readonly") return;
        const active = pi.getActiveTools();
        const allowed = active.filter(name => !trustedTools.has(name));
        // Pi rebuilds its system prompt even for an identical loadout.
        if (allowed.length !== active.length) pi.setActiveTools(allowed);
      };
      pi.on("session_start", restrictReadonly);
      pi.on("before_agent_start", restrictReadonly);
      // Public registration provenance can be checked by the permission gate through this set.
      pi.on("tool_call", event => {
        if (!trustedTools.has(event.toolName)) return;
        if (record.disposed || record.mode() === "readonly") return { block: true, reason: "只读模式不启用 MCP 或 codemode" };
      });
      pi.on("tool_result", event => {
        if (record.disposed || record.mode() === "readonly" || event.toolName !== "tool_search" || event.isError) return;
        const tools = pi.getAllTools();
        if (tools.find(tool => tool.name === "tool_search")?.sourceInfo.path !== "<inline:easymint-tool-search>") return;
        const details = event.details as { loaded?: unknown } | undefined;
        const loaded = Array.isArray(details?.loaded) ? details.loaded.filter((item): item is string => typeof item === "string") : [];
        const query = typeof event.input.query === "string" ? event.input.query : "";
        const state = searchContext(pi, query);
        const guidance = mcpSearchGuidance(state.tools, loaded, query, state.allowTool, state.resources);
        if (!guidance) return;
        const content = loaded.length ? event.content : [{ type: "text" as const, text: "No additional tools loaded; server guidance follows." }];
        return { content: [...content, { type: "text" as const, text: guidance }],
          ...(event.structuredContent !== undefined ? { structuredContent: event.structuredContent } : {}) };
      });
    } },
  ];
}

export function getMcpStatus(projectPath?: string): McpServerStatus[] {
  const records = [...sessions].filter(record => !record.disposed && (!projectPath || record.project === path.resolve(projectPath)));
  return scanMcpServers(projectPath).map(manifest => {
    if (!manifest.enabled) return { name: manifest.name, state: "disabled" };
    if (manifest.pendingApproval) return { name: manifest.name, state: "pending", error: "待确认后启用" };
    if (manifest.type === "sse") return { name: manifest.name, state: "failed", error: "旧 HTTP+SSE 已停用，请改用服务端提供的 Streamable HTTP 端点" };
    const raw = getMcpServerConfig(manifest.name, { projectPath, scope: manifest.scope });
    if (raw) {
      try { toPiMcpEntry(manifest.name, raw, "status"); }
      catch (error) { return { name: manifest.name, state: "failed", error: redact((error as Error).message) }; }
    }
    const statuses = records.flatMap(record => record.statuses).filter(status => status.name === manifest.name);
    const status = statuses.find(status => status.state === "connected") ?? statuses[0];
    if (status) return {
      ...status,
      ...(statuses.some(status => status.state === "connected" && status.browserCompatibility) ? { browserCompatibility: true } : {}),
    };
    return probeStatuses.get(scopeKey(projectPath, manifest.name)) ?? { name: manifest.name, state: "idle", error: records.length ? "当前会话未启用 MCP" : undefined };
  });
}

/** Config changes replace Pi connections, without interrupting the agent's response. */
export function reloadMcpTools(): void {
  probeStatuses.clear();
  for (const record of sessions) void record.controller?.reload().catch(error => console.error("[mcp] 配置重载失败", redact(String(error))));
}
export async function closeMcpContexts(owners: readonly string[]): Promise<void> {
  const affected = [...sessions].filter(record => owners.some(owner => record.owners.has(owner)));
  await Promise.all(affected.map(record => record.controller?.reload()));
}
export async function closeAllMcpClients(): Promise<void> {
  const closing = [...sessions];
  for (const record of closing) record.disposed = true;
  for (const pending of signIns.values()) pending.abort.abort();
  await Promise.allSettled([...closing.map(record => record.controller?.close()), ...[...signIns.values()].map(pending => pending.promise)]);
  sessions.clear();
  probeStatuses.clear();
}

export async function disposeMcpSession(manager: object): Promise<void> {
  // Owner aliases are for recursive permission revocation. Ordinary disposal belongs only to
  // this manager instance, even when children or a resumed session share the logical session id.
  const closing = [...sessions].filter(record => record.manager === manager);
  for (const record of closing) { record.disposed = true; sessions.delete(record); }
  await Promise.all(closing.map(record => record.controller?.close()));
}

async function serverAction(name: string, projectPath: string | undefined, action: "reconnect" | "login" | "logout", prompt?: SignInPrompt, signal?: AbortSignal): Promise<{ ok: boolean; error?: string }> {
  const manifest = scanMcpServers(projectPath).find(server => server.name === name);
  if (!manifest) return { ok: false, error: "服务器不存在" };
  if (!manifest.enabled || manifest.pendingApproval) return { ok: false, error: "服务器已停用或尚未确认启用" };
  const records = [...sessions].filter(record => (!projectPath || record.project === path.resolve(projectPath)) && !record.disposed);
  const available = records.filter(record => record.mode() !== "readonly" && record.controller);
  if (records.length && available.length === 0) return { ok: false, error: "只读会话不连接 MCP" };
  try {
    if (available.length) {
      if (action === "login") {
        // One account, one browser flow. Other sessions pick up the encrypted stored token.
        await available[0]!.controller!.login(name, prompt, signal);
        await Promise.all(available.slice(1).map(record => record.controller!.reconnect(name, signal)));
      } else await Promise.all(available.map(record => record.controller![action](name)));
      return { ok: true };
    }
    const cfg = getMcpServerConfig(name, { projectPath, scope: manifest.scope });
    if (!cfg) return { ok: false, error: "服务器定义已不存在" };
    if (action !== "reconnect") {
      const sdk = await import("@earendil-works/pi-coding-agent");
      const entry = toPiMcpEntry(name, cfg, "settings");
      if (!("url" in entry.config) || Object.keys(entry.config.headers ?? {}).some(header => header.toLowerCase() === "authorization")) {
        return { ok: false, error: "该服务器未使用 OAuth" };
      }
      const credentials = new sdk.McpOAuthCredentialStore(
        new EncryptedMcpAuthBackend(path.join(emAgentDir(), "mcp-auth-v2.json")), path.join(emAgentDir(), "mcp-auth-refresh-locks"));
      if (action === "logout") { credentials.remove(name, entry.config.url); return { ok: true }; }
      const ui = createPiExtensionUi(projectPath);
      await sdk.signInMcpServer({ serverUrl: entry.config.url, store: credentials.forServer(name, entry.config.url),
        signal, settings: { callbackPort: entry.config.oauth?.callbackPort, clientName: entry.config.oauth?.clientName }, prompt: prompt ?? {
          showAuthorizationUrl: url => { void import("electron").then(({ shell }) => shell.openExternal(url.href)); },
          promptForRedirectUrl: signal => ui.input("等待浏览器授权；无法自动回调时可粘贴回调 URL", "http://127.0.0.1:.../callback?code=...", { signal }),
        } });
      probeStatuses.delete(scopeKey(projectPath, name));
      return { ok: true };
    }
    const sdk = await import("@earendil-works/pi-coding-agent");
    const cwd = projectPath ?? process.cwd();
    const source = configSource(manifest.scope, cwd);
    const result = await probeConnection(name, cfg, projectPath ?? process.cwd(), new sdk.McpOAuthCredentialStore(
      new EncryptedMcpAuthBackend(path.join(emAgentDir(), "mcp-auth-v2.json")), path.join(emAgentDir(), "mcp-auth-refresh-locks")), () => {
        const current = scanMcpServers(projectPath).find(server => server.name === name);
        const definition = current && getMcpServerConfig(name, { projectPath, scope: current.scope });
        if (!current?.enabled || current.pendingApproval || !definition || configSource(current.scope, cwd) !== source
          || definitionFingerprint(definition) !== definitionFingerprint(cfg)) throw new Error("MCP 定义或审批已变化");
      }, source);
    // A closed diagnostic connection is a passed test, not a live session connection.
    probeStatuses.set(scopeKey(projectPath, name), { name, state: result.ok ? "idle" : result.state === "needs-auth" ? "needs-auth" : "failed", toolCount: result.toolCount, error: result.error });
    return result;
  } catch (error) { return { ok: false, error: redact((error as Error).message) }; }
}
export const retryMcpServer = (name: string, projectPath?: string) => serverAction(name, projectPath, "reconnect");
export function loginMcpServer(name: string, projectPath?: string): Promise<{ ok: boolean; error?: string }> {
  const key = accountKey(name, projectPath);
  const running = signIns.get(key);
  if (running) return running.promise;
  const abort = new AbortController();
  const ui = createPiExtensionUi(projectPath);
  const promise = serverAction(name, projectPath, "login", {
    showAuthorizationUrl: url => { if (!abort.signal.aborted) void import("electron").then(({ shell }) => shell.openExternal(url.href)); },
    promptForRedirectUrl: signal => ui.input("等待浏览器授权；无法自动回调时可粘贴回调 URL", "http://127.0.0.1:.../callback?code=...", { signal: AbortSignal.any([signal, abort.signal]) }),
  }, abort.signal).finally(() => { signIns.delete(key); });
  signIns.set(key, { abort, promise });
  return promise;
}
export async function logoutMcpServer(name: string, projectPath?: string): Promise<{ ok: boolean; error?: string }> {
  const running = signIns.get(accountKey(name, projectPath));
  running?.abort.abort();
  await running?.promise;
  return serverAction(name, projectPath, "logout");
}

export async function testMcpServer(cfg: McpServerConfig, projectPath = process.cwd()): Promise<{ ok: boolean; error?: string; toolCount?: number }> {
  const sdk = await import("@earendil-works/pi-coding-agent");
  const { InMemoryAuthStorageBackend } = await import("./mcp-test-store");
  const credentials = new sdk.McpOAuthCredentialStore(new InMemoryAuthStorageBackend());
  if ((process.platform === "win32" || process.platform === "darwin") && cfg?.type === "stdio") {
    const fingerprint = definitionFingerprint(cfg);
    const matchesSavedPlaywright = () => {
      const manifest = scanMcpServers(projectPath).find(server => server.name === "playwright");
      const saved = manifest?.scope === "user" && manifest.enabled
        && getMcpServerConfig(manifest.name, { projectPath, scope: "user" });
      return !!saved && definitionFingerprint(saved) === fingerprint;
    };
    if (matchesSavedPlaywright()) {
      return probeConnection("playwright", cfg, projectPath, credentials, () => {
        if (!matchesSavedPlaywright()) throw new Error("MCP 定义或审批已变化");
      }, getMcpConfigPath());
    }
  }
  return probeConnection("connection-test", cfg, projectPath, credentials);
}

async function probeConnection(name: string, cfg: McpServerConfig, projectPath: string,
  credentials: import("@earendil-works/pi-coding-agent").McpOAuthCredentialStore, validate?: () => void, source = "test",
): Promise<{ ok: boolean; error?: string; toolCount?: number; state?: string }> {
  const sdk = await import("@earendil-works/pi-coding-agent");
  let connection: InstanceType<typeof sdk.McpServerConnection> | undefined;
  try {
    const entry = toPiMcpEntry(name, cfg, source);
    const mode = (): PermissionMode => {
      const records = [...sessions].filter(record => record.project === path.resolve(projectPath) && !record.disposed);
      return records.length && records.every(record => record.mode() === "readonly") ? "readonly" : "standard";
    };
    const owner = `mcp-test-${randomUUID()}`;
    connection = new sdk.McpServerConnection({
      entry, cwd: projectPath, credentials,
      connectTimeoutMs: mcpConnectTimeout(name, cfg), onTools: () => {},
      createTransport: (server, cwd, authProvider) => new ProtectedMcpTransport({ entry: server, cwd, authProvider, owner, mode, validate }),
    });
    await connection.getClient();
    return { ok: true, toolCount: connection.tools.length };
  } catch (error) { return { ok: false, error: redact((error as Error).message), state: connection?.state }; }
  finally { await connection?.close(); }
}
