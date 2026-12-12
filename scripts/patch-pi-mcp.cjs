/**
 * Pi MCP 宿主钩子补丁。上游漂移即失败（fail closed）；不复制连接状态机。
 *
 * ── 版本从哪来、谁在引用（改任何一处前先读完）──
 * 期望版本**只**取自本仓库 package.json 的 dependencies["@earendil-works/pi-coding-agent"]。
 * 本文件不写死版本号，升级 SDK 不需要改这里。
 *  - 闸门：已安装版本（node_modules 下该包 package.json 的 version）必须等于声明版本。
 *    两者不等（装了一半、声明写了 ^ 范围）即失败，所以 package.json 里必须写精确版本。
 *  - 缓存：node_modules/.cache/easymint-pi-mcp-<声明版本>.json，存补丁前的原始源码，供幂等重跑。
 *    app/main/services/pi-mcp-patch.test.ts 按**同一命名**读它做夹具，并复制本脚本到临时目录运行；
 *    改命名、改 package.json 的读取路径，都要同步改那个测试（它会在临时目录里伪造 package.json）。
 *  - 复核闸门是下方 expected 的哈希表与文本锚点，不是版本号：上游动过这六个文件就失败，
 *    复核后更新哈希，并在下方写记录。
 *  - 升级时仍要手工改的版本钉：app/main/services/pi-extension-service.test.ts（刻意写死，别改成派生）。
 *
 * 复核记录：
 *  - 1.9.0 → 1.10.0（2026-12-12）：保留延迟命名空间的注册与重连；仅在生成常驻摘要时
 *    过滤服务器指令，仍允许显式发现；OAuth 重连保留取消信号。runtime 与根 JS 导出未变。
 *  - 1.8.0 → 1.9.0（2026-12-10）：仅 MCP index 及声明更新；保留上游工具降级、发现和动态 section，
 *    将 summary opt-out 同步应用于 Codemode namespace；runtime 与根导出未变。
 *  - 1.6.0 → 1.6.1（2026-11-26）：六个文件与 1.6.0 逐字节相同，哈希与锚点均未变。
 *  - 1.6.1 → 1.7.0（2026-11-28）：六个文件与 1.6.1 逐字节相同，哈希与锚点均未变。
 *  - 1.7.0 → 1.8.0（2026-12-04）：runtime 新增无状态握手与工具订阅，index 新增 Shell 导出。
 *    复核这些上游差异后保留现有连接生命周期和取消锚点。
 */
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const PI_PACKAGE = "@earendil-works/pi-coding-agent";
const declaredVersion = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "package.json"), "utf8")).dependencies?.[PI_PACKAGE];
if (typeof declaredVersion !== "string" || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(declaredVersion)) {
  throw new Error(`MCP host hooks need an exact version for ${PI_PACKAGE} in package.json (found ${String(declaredVersion)})`);
}
const PI_VERSION = declaredVersion;
const root = path.join(__dirname, "..", "node_modules", PI_PACKAGE);
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
if (pkg.version !== PI_VERSION) {
  throw new Error(`MCP host hooks require a review for Pi ${pkg.version} (package.json declares ${PI_VERSION})`);
}
// 1.6.0 moves server summaries to pi-mcp; retain the EM opt-out at that call site.
const expected = {
  "dist/extensions/mcp/index.js": "fb6595feaa7d5f7e11cb56293e19dd81d7584b3846832f6b516bdef17ffd0f78",
  "dist/extensions/mcp/index.d.ts": "3a1fec4063e9afc3660693f78339cca3a69c94fd2563fbcd2bda6b532cce991d",
  "dist/extensions/mcp/runtime.js": "78e9fc441c5a349a88340a0a5c3ec6c0dcfa95d96c5e1fa367261fea607ebb5d",
  "dist/extensions/mcp/runtime.d.ts": "bb52791e8f772c7e644cd737a8e6e88e4b710d809b39ee61fa2217d468ffd647",
  "dist/index.js": "f3613e52d6c59b3dab0cce11218b30c2a798596bb118f223e50aa7525d857d32",
  "dist/index.d.ts": "c11e0b9866c25beca811d37691f5c764a98433ed179ced530f6542295bf6ff58",
};
const hash = source => createHash("sha256").update(source).digest("hex");
// Generate from pristine source, not from the previously patched result. Layered patches otherwise
// cease being idempotent as soon as a later edit changes an earlier replacement's text.
// 文件名含版本：升级后不会误用上一版的原始源码。命名与 pi-mcp-patch.test.ts 共用，见文件头。
const cacheFile = path.join(__dirname, `../node_modules/.cache/easymint-pi-mcp-${PI_VERSION}.json`);
const cached = fs.existsSync(cacheFile) ? JSON.parse(fs.readFileSync(cacheFile, "utf8")) : {};
const originals = {}, sources = {}, current = {};
for (const [file, checksum] of Object.entries(expected)) {
  current[file] = fs.readFileSync(path.join(root, file), "utf8");
  originals[file] = cached[file]?.original ?? current[file];
  if (hash(originals[file]) !== checksum || (hash(current[file]) !== checksum && hash(current[file]) !== cached[file]?.appliedHash)) {
    throw new Error("Pi MCP source changed outside the verified patch: " + file);
  }
  sources[file] = originals[file];
}
function patch(file, before, after) {
  const source = sources[file];
  if (source.includes(after)) return;
  if (!source.includes(before) || source.indexOf(before) !== source.lastIndexOf(before)) {
    throw new Error("Pi MCP patch no longer matches: " + file);
  }
  sources[file] = source.replace(before, after);
}
// Keep configured summaries stable across asynchronous connections. The default remains
// upstream behavior; EM opts out of promoting server-provided instructions into the prompt.
patch("dist/extensions/mcp/index.js", `export function renderServersSection(servers) {`, `export function renderServersSection(servers, includeServerInstructions = true) {`);
patch("dist/extensions/mcp/index.js", `mcpServerSummary(server.entry.config.description, server.connection?.instructions)`, `mcpServerSummary(server.entry.config.description, includeServerInstructions ? server.connection?.instructions : undefined)`);
patch("dist/extensions/mcp/index.js", `const section = renderServersSection(servers.filter((server) => !listed.has(mcpNamespace(server.entry.name))));`, `const section = renderServersSection(servers.filter((server) => !listed.has(mcpNamespace(server.entry.name))), options.includeServerInstructionsInSummary !== false);`);
// Pi 1.9 also promotes namespace summaries into the dynamic codemode prompt.
// Only the automatic summary is suppressed. namespace.instructions remains available
// to explicit api()/describeNamespace()/tool_search discovery, after host authorization.
patch("dist/extensions/mcp/index.js", `function serverNamespace(entry, instructions) {`, `function serverNamespace(entry, instructions, includeServerInstructions = true) {`);
patch("dist/extensions/mcp/index.js", `mcpServerSummary(entry.config.description, instructions)`, `mcpServerSummary(entry.config.description, includeServerInstructions ? instructions : undefined)`);
patch("dist/extensions/mcp/index.js", `serverNamespace(entry, connection.instructions)`, `serverNamespace(entry, connection.instructions, options.includeServerInstructionsInSummary !== false)`);
patch("dist/extensions/mcp/index.js", `            const reach = tool.reachesTools?.(event.input);
            if (reach !== undefined) {`, `            const guidanceServer = event.toolName === "tool_search" ? options.toolSearchGuidanceServer?.(event.input) : undefined;
            const reach = tool.reachesTools?.(event.input);
            if (guidanceServer !== undefined) {
                waiting = readyServers.filter((server) => server.entry.name === guidanceServer);
            }
            else if (reach !== undefined) {`);
patch("dist/extensions/mcp/index.js", "        const emitChange = () => {", `        const hostStatus = () => servers.map(server => ({
            name: server.entry.name,
            state: !isEnabled(server) ? "disabled" : server.connection?.state ?? "connecting",
            toolCount: server.connection?.tools.length ?? 0,
            error: server.connection?.error,
        }));
        let hostContext;
        let hostClosed = false;
        let hostReload = Promise.resolve();
        let hostClosing;
        const emitChange = () => {
            options.onStatus?.(hostStatus());`);
patch("dist/extensions/mcp/index.js", '        pi.on("session_start", (_event, ctx) => {', `        const startHostSession = (_event, ctx) => {
            hostContext = ctx;`);
patch("dist/extensions/mcp/index.js", `        });
        // The first prompt waits for servers`, `        };
        pi.on("session_start", startHostSession);
        // The first prompt waits for servers`);
// Preserve Pi's abortable lifetime and tracked actions, including pending startup.
patch("dist/extensions/mcp/index.js", `        pi.on("session_shutdown", async () => {
            session.abort();
            const closing = connections();
            servers = [];
            emitChange();
            await Promise.all([...backgroundActions, ...closing.map((connection) => connection.close())]);
        });`, `        const closeHostConnections = () => {
            session.abort();
            const closing = connections();
            const ready = servers.flatMap(server => [server.ready, server.closing].filter(Boolean));
            for (const server of servers) hideTools(server.entry.name);
            servers = [];
            emitChange();
            return Promise.all([pending, ...backgroundActions, ...ready, ...closing.map(connection => connection.close())]);
        };
        const closeHostSession = () => {
            hostClosed = true;
            return hostClosing ??= Promise.all([hostReload, closeHostConnections()]).then(() => undefined);
        };
        pi.on("session_shutdown", closeHostSession);`);
patch("dist/extensions/mcp/index.js", '        pi.registerCommand("mcp", {', `        // EM controls Pi's connections; reload cancels the old lifetime before starting a new one.
        const waitForHost = async (work, signal) => {
            if (!signal) return await work;
            if (signal.aborted) throw new Error("MCP action cancelled");
            let onAbort;
            try {
                return await Promise.race([work, new Promise((_, reject) => {
                    onAbort = () => reject(new Error("MCP action cancelled"));
                    signal.addEventListener("abort", onAbort, { once: true });
                })]);
            } finally { signal.removeEventListener("abort", onAbort); }
        };
        const requireHostServer = async (name, signal) => {
            await waitForHost(hostReload, signal);
            if (hostClosed || session.signal.aborted) throw new Error("MCP session is closed");
            const lifetime = session.signal;
            const server = findServer(name);
            if (!server) throw new Error("MCP server is unavailable: " + name);
            await waitForHost(server.ready, signal ? AbortSignal.any([lifetime, signal]) : lifetime);
            if (hostClosed || lifetime.aborted || server !== findServer(name)) throw new Error("MCP session changed");
            return server;
        };
        const hostController = {
            status: hostStatus,
            serverGuidance: () => servers.filter(isEnabled).map(server => ({
                name: server.entry.name, scope: server.entry.scope ?? "global", exposure: exposureOf(server.entry),
                hasResources: !!server.connection?.hasResources,
                instructions: server.connection?.state === "connected" ? server.connection.instructions : undefined,
            })),
            close: closeHostSession,
            reload: () => {
                const work = hostReload.then(async () => {
                    if (hostClosed || !hostContext) return;
                    await closeHostConnections();
                    if (!hostClosed) startHostSession({}, hostContext);
                });
                hostReload = work.catch(() => undefined);
                return work;
            },
            ready: async () => { await hostReload; await pending; },
            reconnect: async (name, signal) => {
                const server = await requireHostServer(name, signal);
                const error = await track(reconnect(server, signal));
                if (error) throw new Error(error);
                if (!session.signal.aborted) ensureDiscoveryActive(hostContext);
            },
            login: async (name, hostPrompt, signal) => {
                const server = await requireHostServer(name, signal);
                if (!usesOAuth(server)) throw new Error("MCP server does not use OAuth: " + name);
                const error = await track(signIn(server, hostPrompt ?? {
                    showAuthorizationUrl: url => { openUrl(url.href); },
                    promptForRedirectUrl: signal => hostContext.ui.input(
                        "等待浏览器授权；无法自动回调时可粘贴回调 URL", "http://127.0.0.1:.../callback?code=...", { signal }),
                }, signal));
                if (error) throw new Error(error);
                if (!session.signal.aborted) ensureDiscoveryActive(hostContext);
            },
            logout: async name => { await track(signOut(await requireHostServer(name))); },
        };
        options.onController?.(hostController);
        pi.registerCommand("mcp", {`);
// Capture the lifetime before lazy loading; a reload must not give an old sign-in a new signal.
patch("dist/extensions/mcp/index.js", `            const runtime = await loadMcpRuntime();
            const signal = cancel ? AbortSignal.any([session.signal, cancel]) : session.signal;`, `            const signal = cancel ? AbortSignal.any([session.signal, cancel]) : session.signal;
            const runtime = await loadMcpRuntime();`);
patch("dist/extensions/mcp/index.js", `            // The challenge that asked for this sign-in (for example for more scope) is answered.`, `            if (signal.aborted) return "Sign-in cancelled.";
            // The challenge that asked for this sign-in (for example for more scope) is answered.`);
patch("dist/extensions/mcp/index.js", `                const attempt = connection.reconnect();
                declarePendingReconnect(server, attempt.catch(() => undefined));
                await attempt;
            }
            catch (error) {
                return \`Signed in, but \${errorMessage(error)}\`;`, `                const attempt = connection.reconnect(signal);
                declarePendingReconnect(server, attempt.catch(() => undefined));
                await attempt;
            }
            catch (error) {
                if (signal.aborted) return "Sign-in cancelled.";
                return \`Signed in, but \${errorMessage(error)}\`;`);
patch("dist/extensions/mcp/index.js", `        const reconnect = async (server) => {`, `        const reconnect = async (server, signal) => {`);
patch("dist/extensions/mcp/index.js", `                await previous;
                await connection.reconnect();`, `                await waitForHost(previous, signal);
                await connection.reconnect(signal);`);
// Closing the current client cancels initialize/discovery without permanently closing the server.
// Keep this on Pi's own client/connection; subsequent retries can still reconnect after logout.
patch("dist/extensions/mcp/runtime.js", `        this.shutdown.signal.addEventListener("abort", closeClient, { once: true });`, `        this.shutdown.signal.addEventListener("abort", closeClient, { once: true });
        this.hostCancelConnect = closeClient;`);
patch("dist/extensions/mcp/runtime.js", `            this.shutdown.signal.removeEventListener("abort", closeClient);`, `            this.shutdown.signal.removeEventListener("abort", closeClient);
            if (this.hostCancelConnect === closeClient) this.hostCancelConnect = undefined;`);
patch("dist/extensions/mcp/runtime.js", `    async reconnect() {
        await this.opening?.catch(() => undefined);
        if (this.client)
            await this.dropClient(this.client);
        await this.getClient();
    }`, `    async reconnect(signal) {
        const onAbort = () => { void this.hostCancelConnect?.(); };
        signal?.addEventListener("abort", onAbort, { once: true });
        try {
            signal?.throwIfAborted();
            await this.opening?.catch(() => undefined);
            signal?.throwIfAborted();
            if (this.client) await this.dropClient(this.client);
            signal?.throwIfAborted();
            await this.getClient();
            signal?.throwIfAborted();
        } finally { signal?.removeEventListener("abort", onAbort); }
    }`);
patch("dist/extensions/mcp/runtime.d.ts", `    reconnect(): Promise<void>;`, `    reconnect(signal?: AbortSignal): Promise<void>;`);
patch("dist/extensions/mcp/runtime.js", `        this.createTransport = options.createTransport;`, `        this.createTransport = options.createTransport;
        this.connectTimeoutMs = options.connectTimeoutMs;`);
patch("dist/extensions/mcp/runtime.js", `            await client.connect(transport);`, `            let connectTimer;
            let connectTimedOut = false;
            try {
                if (this.connectTimeoutMs) connectTimer = setTimeout(() => {
                    connectTimedOut = true;
                    void closeClient();
                }, this.connectTimeoutMs);
                await client.connect(transport);
            } catch (error) {
                if (connectTimedOut) throw new Error("MCP initialize timed out after " + this.connectTimeoutMs + " ms");
                throw error;
            } finally { clearTimeout(connectTimer); }`);
patch("dist/extensions/mcp/index.js", `                credentials: getCredentials(runtime),`, `                credentials: getCredentials(runtime),
                connectTimeoutMs: options.connectTimeoutMs?.(server.entry),`);
patch("dist/extensions/mcp/runtime.d.ts", `        credentials: McpOAuthCredentialStore;`, `        credentials: McpOAuthCredentialStore;
        connectTimeoutMs?: number;`);
const hooks = `
/** Version-pinned EM host hooks; see scripts/patch-pi-mcp.cjs. */
export interface McpHostStatus {
    name: string;
    state: "connecting" | "connected" | "disconnected" | "needs-auth" | "failed" | "closed" | "disabled";
    toolCount: number;
    error?: string;
}
export interface McpHostController {
    status(): McpHostStatus[];
    serverGuidance(): Array<{ name: string; scope: string; exposure: string; hasResources: boolean; instructions?: string }>;
    close(): Promise<void>;
    reload(): Promise<void>;
    ready(): Promise<void>;
    reconnect(name: string, signal?: AbortSignal): Promise<void>;
    login(name: string, prompt?: import('./oauth.ts').McpSignInPrompt, signal?: AbortSignal): Promise<void>;
    logout(name: string): Promise<void>;
}
`;
patch("dist/extensions/mcp/index.d.ts", `export interface McpExtensionOptions {`, `${hooks}
export interface McpExtensionOptions {
    /** Allow server instructions as fallback in the always-on server summary (default true). */
    includeServerInstructionsInSummary?: boolean;
    /** Exact server needed by a guidance-only search; other searches retain Pi's normal readiness policy. */
    toolSearchGuidanceServer?: (input: Record<string, unknown>) => string | undefined;
    onStatus?: (status: McpHostStatus[]) => void;
    onController?: (controller: McpHostController) => void;
    connectTimeoutMs?: (entry: McpServerEntry) => number;`);
patch("dist/index.js", `export { createMcpExtension } from "./extensions/mcp/index.js";`, `export { createMcpExtension } from "./extensions/mcp/index.js";
export { McpOAuthCredentialStore } from "./extensions/mcp/oauth.js";
export { McpServerConnection } from "./extensions/mcp/runtime.js";`);
patch("dist/index.d.ts", `export { createMcpExtension, type McpExtensionOptions, type McpTransportFactory } from "./extensions/mcp/index.ts";`, `export { createMcpExtension, type McpExtensionOptions, type McpTransportFactory, type McpHostController, type McpHostStatus } from "./extensions/mcp/index.ts";
export { McpOAuthCredentialStore } from "./extensions/mcp/oauth.ts";
export { McpServerConnection } from "./extensions/mcp/runtime.ts";
export type { AuthStorageBackend } from "./core/auth-storage.ts";`);
patch("dist/index.js", "//# sourceMappingURL=index.js.map", "export { signInMcpServer } from './extensions/mcp/oauth.js';\n//# sourceMappingURL=index.js.map");
patch("dist/index.d.ts", "//# sourceMappingURL=index.d.ts.map", "export { signInMcpServer } from './extensions/mcp/oauth.ts';\n//# sourceMappingURL=index.d.ts.map");
// Preserve diagnostics through the host's asynchronous transport wrapper.
patch("dist/extensions/mcp/runtime.js", `const stdio = transport instanceof StdioTransport ? transport : undefined;`, `const stdio = typeof transport.stderr === "string" ? transport : undefined;`);
patch("dist/extensions/mcp/runtime.js", `            if (transport instanceof StdioTransport) {`, `            if (typeof transport?.stderr === "string") {`);
const nextCache = {};
for (const [file, source] of Object.entries(sources)) {
  if (source !== current[file]) {
    const target = path.join(root, file);
    fs.writeFileSync(target + ".em-tmp", source);
    fs.renameSync(target + ".em-tmp", target);
  }
  nextCache[file] = { original: originals[file], appliedHash: hash(source) };
}
fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
fs.writeFileSync(cacheFile + ".tmp", JSON.stringify(nextCache));
fs.renameSync(cacheFile + ".tmp", cacheFile);
console.log(`[patch-pi-mcp] Pi ${PI_VERSION} host hooks verified`);
