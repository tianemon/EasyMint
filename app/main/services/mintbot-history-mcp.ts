import { readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { ProjectService } from "./project-service";
import type { getDefineToolFn } from "./pi-sdk";
import { historyTool, readProjectSession } from "./project-session-read";
import { emHome } from "../utils/paths";

type ReadProjects = Pick<ProjectService, "list">;
const clientInfo = { name: "easymint-mintbot", version: "1" };
const fullActions = ["session_latest", "session_list", "session_read", "session_grep", "session_agents"] as const;

type HistoryResult = Awaited<ReturnType<typeof readProjectSession>>;
type ReadOrigin = (source: "catalog" | "em" | "aab", projectId?: string) => void;

/** A built-in MCP server, privately connected to the Bot. No listener or session mutation API. */
export async function historyServer(projects: ReadProjects, onRead: ReadOrigin, dataDir = emHome(), requestedAt?: Date) {
  const [{ Server }, { CallToolRequestSchema, ListToolsRequestSchema }] = await Promise.all([
    import("@modelcontextprotocol/sdk/server/index.js"),
    import("@modelcontextprotocol/sdk/types.js"),
  ]);
  const server = new Server({ name: "easymint-history", version: "1" }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [historyTool] }));
  server.setRequestHandler(CallToolRequestSchema, async (req, context) => {
    if (req.params.name !== historyTool.name) throw new Error("未知的 EM 历史读取操作。");
    const result: HistoryResult = await readProjectSession(
      projects,
      req.params.arguments,
      context.signal,
      dataDir,
      requestedAt,
    );
    if ("projectId" in result && result.projectId) onRead("em", result.projectId);
    else onRead("catalog");
    return { content: [{ type: "text", text: JSON.stringify(result) }] };
  });
  return server;
}

// Use the locally installed package entry point. npm's Windows .cmd wrapper
// would require a shell; the package itself runs directly with Node/Electron.
export async function localAabEntry() {
  for (const bin of (process.env.PATH ?? "").split(path.delimiter)) {
    if (!path.isAbsolute(bin) || path.basename(bin) === ".bin") continue;
    const candidates = [
      path.join(bin, "aab"),
      path.join(bin, "node_modules", "@tianemon", "ai-agent-bridge", "bin", "aab.mjs"),
      path.resolve(bin, "../lib/node_modules/@tianemon/ai-agent-bridge/bin/aab.mjs"),
    ];
    for (const candidate of candidates) {
      try {
        const entry = await realpath(candidate);
        if (path.basename(entry) !== "aab.mjs") continue;
        const manifest = JSON.parse(await readFile(path.resolve(path.dirname(entry), "../package.json"), "utf8"));
        if (manifest.name === "@tianemon/ai-agent-bridge") return entry;
      } catch {
        /* Try the next installation directory. */
      }
    }
  }
  throw new Error("没有找到本机安装的 AI Agent Bridge。EM 项目历史仍可用 project_session_read 查询。");
}

const aabSchema = z
  .object({
    action: z.enum(fullActions),
    agent: z.string().optional(),
    session: z.string().optional(),
    turns: z.string().optional(),
    project: z.string().optional(),
    since: z.string().optional(),
    scope: z.enum(["auto", "project", "global"]).optional(),
    query: z.string().optional(),
    limit: z.number().int().positive().max(50).optional(),
    maxChars: z.number().int().min(200).max(20000).optional(),
    known: z
      .object({
        agent: z.string().optional(),
        session: z.string().optional(),
        turns: z.string().optional(),
        project: z.string().optional(),
        since: z.string().optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

export async function callLocalAab(raw: unknown, cwd: string, signal?: AbortSignal) {
  const { action, ...args } = aabSchema.parse(raw);
  if (action === "session_grep" && !args.query?.trim()) throw new Error("关键词不能为空。");
  signal?.throwIfAborted();
  const entry = await localAabEntry();
  const env: Record<string, string> = { ELECTRON_RUN_AS_NODE: "1", EASYMINT_HOME: emHome() };
  for (const key of ["AAB_LANG", "LANG", "LC_MESSAGES", "LC_ALL", "CODEX_HOME", "CLAUDE_CONFIG_DIR", "DSH_HOME"]) {
    if (process.env[key]) env[key] = process.env[key]!;
  }
  const [{ Client }, { StdioClientTransport }] = await Promise.all([
    import("@modelcontextprotocol/sdk/client/index.js"),
    import("@modelcontextprotocol/sdk/client/stdio.js"),
  ]);
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [entry, "mcp"],
    cwd,
    env,
    stderr: "ignore",
  });
  const client = new Client(clientInfo);
  try {
    await client.connect(transport, { signal, timeout: 10000 });
    signal?.throwIfAborted();
    // A project-specific request should not silently fall back to the entire machine.
    const scope = args.scope ?? (args.project || args.known?.project ? "project" : undefined);
    const response = await client.callTool(
      { name: action, arguments: { ...args, ...(scope ? { scope } : {}) } },
      undefined,
      { signal, timeout: 60000 },
    );
    return toolResponse(response);
  } finally {
    await client.close();
  }
}

function toolResponse(response: Record<string, unknown>) {
  if (!Array.isArray(response.content)) throw new Error("MCP 服务没有返回文本。");
  const content = response.content
    .filter((c): c is { type: "text"; text: string } => c?.type === "text" && typeof c.text === "string")
    .map((c) => ({ type: "text" as const, text: c.text }));
  if (response.isError) throw new Error(content.map((c) => c.text).join("\n") || "历史查询失败。");
  return { content, details: {} };
}

export function createMintBotHistoryTools(
  defineTool: Awaited<ReturnType<typeof getDefineToolFn>>,
  projects: ReadProjects,
  getAabCwd: () => string,
  onRead: ReadOrigin,
  requestedAt?: Date,
) {
  return [
    defineTool({
      name: historyTool.name,
      label: "EasyMint 项目与会话记录",
      description: historyTool.description,
      parameters: historyTool.inputSchema,
      async execute(_id: string, raw: Record<string, unknown>, signal?: AbortSignal) {
        signal?.throwIfAborted();
        const [server, { Client }, { InMemoryTransport }] = await Promise.all([
          historyServer(projects, onRead, emHome(), requestedAt),
          import("@modelcontextprotocol/sdk/client/index.js"),
          import("@modelcontextprotocol/sdk/inMemory.js"),
        ]);
        const client = new Client(clientInfo);
        const [local, remote] = InMemoryTransport.createLinkedPair();
        try {
          await server.connect(remote);
          await client.connect(local, { signal });
          const response = await client.callTool({ name: historyTool.name, arguments: raw }, undefined, {
            signal,
            timeout: 60000,
          });
          return toolResponse(response);
        } finally {
          await client.close();
          await server.close();
        }
      },
    }),
    defineTool({
      name: "aab",
      label: "AI Agent Bridge",
      description:
        "通过本机安装的完整版 AAB 读取其他 Agent 的会话。用户指向 Codex、Claude 等工具或要求跨工具查询时使用。EM 项目默认用 project_session_read。",
      parameters: {
        type: "object",
        required: ["action"],
        properties: {
          action: { type: "string", enum: fullActions },
          agent: { type: "string", description: "如 codex、claude、workbuddy、auto" },
          project: { type: "string", description: "本机项目路径" },
          session: { type: "string", description: "会话 ID 或前缀" },
          query: { type: "string" },
          turns: { type: "string", description: "例如 last:1、12-14" },
          since: { type: "string" },
          scope: { type: "string", enum: ["project", "global", "auto"] },
          limit: { type: "integer" },
          maxChars: { type: "integer" },
          known: {
            type: "object",
            properties: {
              agent: { type: "string" },
              project: { type: "string" },
              session: { type: "string" },
              turns: { type: "string" },
              since: { type: "string" },
            },
          },
        },
      },
      async execute(_id: string, raw: unknown, signal?: AbortSignal) {
        const response = await callLocalAab(raw, getAabCwd(), signal);
        onRead("aab");
        return response;
      },
    }),
  ];
}
