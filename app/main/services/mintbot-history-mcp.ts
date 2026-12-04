import type { ProjectService } from "./project-service";
import type { getDefineToolFn } from "./pi-sdk";
import { historyTool, projectSessionReadCondition, readProjectSession } from "./project-session-read";
import { emHome } from "../utils/paths";
import { bindProjectDirectory, sameProjectDirectory, type ProjectDirectory } from "./project-directory";

type ReadProjects = Pick<ProjectService, "list">;
const clientInfo = { name: "easymint-mintbot", version: "1" };

type HistoryResult = Awaited<ReturnType<typeof readProjectSession>> & { workspaceId?: string };
/** Device-facing contract. The caller sends project/session references; this implementation resolves local paths. */
export interface MintBotProjectReader {
  read(args: Parameters<typeof readProjectSession>[1], signal?: AbortSignal, requestedAt?: Date): Promise<HistoryResult>;
}
export function localMintBotProjectReader(projects: ReadProjects, dataDir = emHome()): MintBotProjectReader {
  return { async read(args, signal, requestedAt) {
    let bound: { projectId: string; directory: ProjectDirectory } | undefined;
    const page = await readProjectSession(projects, args, signal, dataDir, requestedAt, project => {
      if (project.exists) bound = { projectId: project.id, directory: bindProjectDirectory(project.path) };
    });
    if (!bound) return page;
    const project = projects.list().find(row => row.id === bound?.projectId);
    if (!project?.exists || !sameProjectDirectory(bound.directory, bindProjectDirectory(project.path))) {
      throw new Error("查询期间项目目录已变化，请重新核对。");
    }
    return { ...page, workspaceId: bound.directory.directoryId };
  } };
}
type ReadOrigin = (source: "catalog" | "em", projectId?: string, workspaceId?: string) => void;

/** A built-in MCP server, privately connected to the Bot. No listener or session mutation API. */
export async function historyServer(projects: ReadProjects, onRead: ReadOrigin, dataDir = emHome(), requestedAt?: Date, reader = localMintBotProjectReader(projects,dataDir)) {
  const [{ Server }, { CallToolRequestSchema, ListToolsRequestSchema }] = await Promise.all([
    import("@modelcontextprotocol/sdk/server/index.js"),
    import("@modelcontextprotocol/sdk/types.js"),
  ]);
  const server = new Server({ name: "easymint-history", version: "1" }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [historyTool] }));
  server.setRequestHandler(CallToolRequestSchema, async (req, context) => {
    if (req.params.name !== historyTool.name) throw new Error("未知的 EM 历史读取操作。");
    const { workspaceId, ...result } = await reader.read(req.params.arguments, context.signal, requestedAt);
    if ("projectId" in result && result.projectId) onRead("em", result.projectId, workspaceId);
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
  onRead: (source:"catalog"|"em",projectId?:string,hasEvidence?:boolean)=>Record<string,unknown>|void,
  requestedAt?: Date,
  live?: {
    source(): {projectId: string; sessionId?: string} | undefined;
    status(id: string): string;
    recent(sessionId?: string): Promise<unknown>;
  },
  reader = localMintBotProjectReader(projects),
) {
  return [
    defineTool({
      name: historyTool.name,
      label: "EasyMint 项目与会话记录",
      description: historyTool.description + (live ? " 省略项目可使用来源项目。read_recent 读取当前窗口所选或点名会话的最近消息和实时状态。" : ""),
      parameters: live ? { ...historyTool.inputSchema, properties: { ...historyTool.inputSchema.properties,
        action: {type:"string", enum:[...historyTool.inputSchema.properties.action.enum, "read_recent"]},
      } } : historyTool.inputSchema,
      async execute(_id: string, raw: Record<string, unknown>, signal?: AbortSignal) {
        signal?.throwIfAborted();
        const source = live?.source();
        if (raw.action === "read_recent" && live) {
          if (!source || (raw.project && raw.project !== source.projectId && raw.project !== projects.list().find(p => p.id === source.projectId)?.name)) throw new Error("请在来源项目读取实时状态，其他项目请读取历史轮次。");
          const snapshot = await live.recent(typeof raw.sessionId === "string" ? raw.sessionId : undefined);
          signal?.throwIfAborted();
          return { content: [{type:"text" as const, text:JSON.stringify(snapshot)}], details:onRead("em",source.projectId,true) ?? {} };
        }
        const args = { ...raw };
        if (source && args.action !== "list_projects") {
          args.project ??= source.projectId;
          if (args.action === "read_turns" && args.project === source.projectId && !args.sessionId) args.sessionId = source.sessionId;
        }
        let origin: "catalog" | "em" = "catalog";
        let projectId: string | undefined, workspaceId: string | undefined;
        const [server, { Client }, { InMemoryTransport }] = await Promise.all([
          historyServer(projects, (source, id, directoryId) => {
            origin = source; projectId = id; workspaceId = directoryId;
          }, emHome(), requestedAt, reader),
          import("@modelcontextprotocol/sdk/client/index.js"),
          import("@modelcontextprotocol/sdk/inMemory.js"),
        ]);
        const client = new Client(clientInfo);
        const [local, remote] = InMemoryTransport.createLinkedPair();
        try {
          await server.connect(remote);
          await client.connect(local, { signal });
          const response = await client.callTool({ name: historyTool.name, arguments: args }, undefined, {
            signal,
            timeout: 60000,
          });
          const result = toolResponse(response);
          const page=result.content[0] ? JSON.parse(result.content[0].text) : undefined;
          if (source && live && live.source()?.projectId === source.projectId && args.action === "list_sessions" && page && result.content[0]) {
            if (page.projectId === source.projectId && Array.isArray(page.sessions)) {
              page.selectedSessionId = source.sessionId;
              for (const session of page.sessions) session.status = live.status(session.sessionId);
              result.content[0].text = JSON.stringify(page);
            }
          }
          signal?.throwIfAborted();
          // A known-empty catalog has no paths or names. Ranked pages with local identifiers remain evidence.
          const emptyCatalog=Array.isArray(page?.projects) && !page.projects.length && !page.total && !page.nextOffset;
          const scope = onRead(origin,projectId,!emptyCatalog) ?? {};
          const successful = page && !page.status && (Boolean(projectId) || args.action === "list_projects" && Array.isArray(page.projects));
          const listed = args.action === "list_projects" ? page?.projects : args.action === "list_sessions" ? page?.sessions : undefined;
          const baseline = Array.isArray(listed) && Number.isSafeInteger(page.total) ? {
            total:page.total, returned:listed.length, offset:typeof args.offset === "number" ? args.offset : 0, nextOffset:page.nextOffset,
          } : undefined;
          const observed = successful ? projectSessionReadCondition(args,requestedAt) : undefined;
          return {...result,details:{...scope,...(observed ? {mintbotDeviceRead:{
            action:args.action, ...observed,
            ...(workspaceId ? {workspaceId} : {}),
            ...(typeof page.sessionId === "string" ? {sessionId:page.sessionId} : {}),
            ...(baseline ? {baseline} : {}),
          }} : {})}};
        } finally {
          await client.close();
          await server.close();
        }
      },
    }),
  ];
}

/** A research worker may query only the project bound at admission. */
export async function projectResearchHistory(project: ReturnType<ReadProjects["list"]>[number], check: () => void) {
  const { getDefineToolFn } = await import("./pi-sdk");
  const define = await getDefineToolFn();
  const [tool] = createMintBotHistoryTools(define, {list:() => [project]}, check);
  return define({
    ...tool,
    description:"读取本次绑定项目的 EasyMint 会话记录。list_sessions 列会话，search_turns 定位轮次，read_turns 读取结论与证据。",
    async execute(id, raw, signal, onUpdate, context) {
      check();
      const input = raw as Record<string,unknown>;
      if (input.project && input.project !== project.id && input.project !== project.name) throw new Error("仅可读取本次调查绑定的项目。");
      return tool.execute(id,{...input,project:project.id},signal,onUpdate,context);
    },
  });
}
