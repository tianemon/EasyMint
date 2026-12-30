import { z } from "zod";
import type { MintBotSessionGroup } from "../../shared/mintbot";
import type { ProjectService } from "./project-service";
import type { getDefineToolFn } from "./pi-sdk";
import { historyTool, projectSessionReadCondition, readProjectSession } from "./project-session-read";
import { emHome } from "../utils/paths";
import { bindProjectDirectory, sameProjectDirectory, type ProjectDirectory } from "./project-directory";

type ReadProjects = Pick<ProjectService, "list">;
const clientInfo = { name: "easymint-mintbot", version: "1" };
const directoryQuery = z.object({
  action: z.literal("list_directory"),
  project: z.string().trim().min(1).optional(),
  query: z.string().trim().optional(),
  limit: z.number().int().positive().default(Number.MAX_SAFE_INTEGER),
  offset: z.number().int().nonnegative().default(0),
}).strict();

type HistoryResult = (Awaited<ReturnType<typeof readProjectSession>> & { workspaceId?: string }) | {
  status: "project_access_denied" | "device_offline";
  message: string;
  workspaceId?: never;
  projectId?: never;
};
/** Device-facing contract. The caller sends project/session references; this implementation resolves local paths. */
export interface MintBotProjectReader {
  read(args: Parameters<typeof readProjectSession>[1], signal?: AbortSignal, requestedAt?: Date, transcript?: boolean): Promise<HistoryResult>;
}
export function projectSessionStatus(state: import("../../shared/agent-status").AgentBusyState) {
  if (state.waiting || state.pendingAsks?.length) return "waiting";
  if (state.compacting) return "compacting";
  return state.running ? "running" : "idle";
}

export function localMintBotProjectReader(projects: ReadProjects, dataDir = emHome()): MintBotProjectReader {
  return { async read(args, signal, requestedAt, transcript) {
    let bound: { projectId: string; directory: ProjectDirectory } | undefined;
    const page = await readProjectSession(projects, args, signal, dataDir, requestedAt, project => {
      if (project.exists) bound = { projectId: project.id, directory: bindProjectDirectory(project.path) };
    }, transcript);
    if (!bound) return page;
    const project = projects.list().find(row => row.id === bound?.projectId);
    if (!project?.exists || !sameProjectDirectory(bound.directory, bindProjectDirectory(project.path))) {
      throw new Error("查询期间项目目录已变化，请重新核对。");
    }
    return { ...page, workspaceId: bound.directory.directoryId };
  } };
}
type ReadOrigin = (source: "catalog" | "em", projectId?: string, workspaceId?: string, transcriptPage?: {sessionId:string}) => void;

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
    const args=req.params.arguments;
    const { workspaceId, ...result } = await reader.read(args, context.signal, requestedAt, args?.action==="read_turns"||args?.action==="search_turns");
    if ("plainText" in result && typeof result.plainText==="string") {
      onRead("em",result.projectId,workspaceId,{sessionId:result.sessionId});
      const {plainText,text:_text,...page}=result;
      const more = [page.nextCharOffset!==null && `当前页正文：charOffset=${page.nextCharOffset}；pageRef=${page.pageRef}`+(page.pageTurns?`；turns=${page.pageTurns}`:""),
        page.nextTurns && `下一组轮次：turns=${page.nextTurns}`, "nextOffset" in page && page.nextOffset!==null && `下一组目录：offset=${page.nextOffset}`].filter(Boolean);
      return {content:[{type:"text" as const,text:plainText+(more.length?"\n\n续读："+more.join("；"):"")}]};
    }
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
    status(id: string, projectId: string): ReturnType<typeof projectSessionStatus> | undefined;
    conversation?(raw:Record<string, unknown>, signal?:AbortSignal):Promise<{content:{type:"text";text:string}[];details:unknown}>;
    recent(sessionId?: string): Promise<unknown>;
    directory?(signal?: AbortSignal): Promise<MintBotSessionGroup[]>;
  },
  reader = localMintBotProjectReader(projects),
) {
  return [
    defineTool({
      name: historyTool.name,
      label: "EasyMint 项目与会话记录",
      description: "只读查询已授权项目及会话，含已关闭窗口的历史。list_projects 列登记项目，list_sessions 列项目会话及状态（idle 空闲、running 运行中、waiting 等待用户、compacting 压缩中、unknown 未知），search_turns 按关键词或日期查预览，默认 10 条。read_turns 读取有效分支的可见正文。权限不足或设备离线时结果可能不全。" + (live ? " 省略项目可使用来源项目。read_recent 读取来源项目的最近消息和实时状态。" : "") + (live?.conversation ? " read_conversation 读取 MiBo 主对话（kind=main, turnRef）、任务执行（kind=worker, taskId, runId）或计划运行（kind=schedule, taskId, runId）。读取不唤醒会话。" : "") +
        (live?.directory ? " list_directory 查看各工作空间的会话类型、状态和跟进任务。project 可填工作空间 ID 或名称，省略则查全部。query 筛选标题，支持 limit 和 offset。" : ""),
      parameters: live ? { ...historyTool.inputSchema, properties: { ...historyTool.inputSchema.properties,
        ...(live.conversation ? {kind:{type:"string",enum:["main","worker","schedule"]},taskId:{type:"string"},runId:{type:"string"}} : {}),
        action: {type:"string", enum:[...historyTool.inputSchema.properties.action.enum, "read_recent", ...(live.conversation?["read_conversation"]:[]), ...(live.directory ? ["list_directory"] : [])]},
      } } : historyTool.inputSchema,
      async execute(_id: string, raw: Record<string, unknown>, signal?: AbortSignal) {
        signal?.throwIfAborted();
        if (raw.action==="read_conversation" && live?.conversation) return live.conversation(raw,signal);
        const source = live?.source();
        if (raw.action === "list_directory" && live?.directory) {
          const {project,query,limit,offset} = directoryQuery.parse(raw);
          const groups = await live.directory(signal);
          signal?.throwIfAborted();
          const exact = project && groups.find(group => group.id === project);
          const selected = exact ? [exact] : project
            ? groups.filter(group => group.name.toLowerCase() === project.toLowerCase()) : groups;
          if (project && selected.length !== 1) {
            const matches = selected.map(({id,name}) => ({id,name}));
            const status = matches.length ? "ambiguous_workspace" : "workspace_not_found";
            return {content:[{type:"text" as const,text:JSON.stringify({status,matches})}],details:{}};
          }
          const needle = query?.toLowerCase();
          const rows = selected.flatMap(({id,name,projectId,sessions}) => sessions
            .filter(session => !needle || session.title.toLowerCase().includes(needle))
            .map(({id:sessionId,...session}) => ({workspace:{id,name},projectId,sessionId,...session,
              ...(projectId && session.kind==="development" ? {status:live.status(sessionId,projectId) ?? "unknown"} : {})})));
          return {content:[{type:"text" as const,text:JSON.stringify({
            sessions:rows.slice(offset,offset+limit),total:rows.length,nextOffset:offset+limit<rows.length ? offset+limit : null,
          })}],details:{}};
        }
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
        let projectId: string | undefined, workspaceId: string | undefined, transcriptPage: {sessionId:string}|undefined;
        const [server, { Client }, { InMemoryTransport }] = await Promise.all([
          historyServer(projects, (source, id, directoryId, plainPage) => {
            origin = source; projectId = id; workspaceId = directoryId; transcriptPage=plainPage;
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
          const page=transcriptPage ?? (result.content[0] ? JSON.parse(result.content[0].text) : undefined);
          if (live && args.action === "list_sessions" && typeof page?.projectId === "string" && Array.isArray(page.sessions) && result.content[0]) {
            if (source && source.projectId === page.projectId && live.source()?.projectId === source.projectId) page.selectedSessionId = source.sessionId;
            for (const session of page.sessions) session.status ??= live.status(session.sessionId,page.projectId) ?? "unknown";
            result.content[0].text = JSON.stringify(page);
          }
          signal?.throwIfAborted();
          if (page?.status === "project_access_denied" || page?.status === "device_offline") return { ...result, details: {} };
          // A known-empty catalog has no paths or names. Ranked pages with local identifiers remain evidence.
          const emptyCatalog=Array.isArray(page?.projects) && !page.projects.length && !page.total && !page.nextOffset;
          const scope = onRead(origin,projectId,!emptyCatalog) ?? {};
          const successful = page && !page.status && (Boolean(projectId) || args.action === "list_projects" && Array.isArray(page.projects));
          const listed = args.action === "list_projects" ? page?.projects : args.action === "list_sessions" ? page?.sessions : undefined;
          const baseline = Array.isArray(listed) && Number.isSafeInteger(page.total) ? {
            total:page.total, returned:listed.length, offset:typeof args.offset === "number" ? args.offset : 0, nextOffset:page.nextOffset,
          } : undefined;
          const observed = successful && !args.subagentId && !args.listSubagents
            ? projectSessionReadCondition(args,requestedAt) : undefined;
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
    description:"读取本次绑定项目的 EasyMint 会话记录。list_sessions 列全部会话标题和 ID，可用 query 筛选标题；search_turns 可直接按关键词或日期查正文，read_turns 默认读取用户和助手的可见正文；核对过程时可显式设 evidence=true。",
    async execute(id, raw, signal, onUpdate, context) {
      check();
      const input = raw as Record<string,unknown>;
      if (input.project && input.project !== project.id && input.project !== project.name) throw new Error("仅可读取本次调查绑定的项目。");
      return tool.execute(id,{...input,project:project.id},signal,onUpdate,context);
    },
  });
}
