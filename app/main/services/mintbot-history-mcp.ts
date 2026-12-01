import type { ProjectService } from "./project-service";
import type { getDefineToolFn } from "./pi-sdk";
import { historyTool, readProjectSession } from "./project-session-read";
import { emHome } from "../utils/paths";

type ReadProjects = Pick<ProjectService, "list">;
const clientInfo = { name: "easymint-mintbot", version: "1" };

type HistoryResult = Awaited<ReturnType<typeof readProjectSession>>;
type ReadOrigin = (source: "catalog" | "em", projectId?: string) => void;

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
  ];
}
