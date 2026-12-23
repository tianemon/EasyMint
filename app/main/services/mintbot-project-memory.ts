import { z } from "zod";
import { MEMORY_DOCUMENT_FILES } from "../../shared/memory";
import { readDocument } from "./memory/document-store";
import { MEMORY_HISTORY_FILE, memoryFile, readMemoryHistory } from "./memory/markdown";
import { projectHistorySource } from "./memory/project-history";
import type { getDefineToolFn } from "./pi-sdk";
import type { ProjectService } from "./project-service";
import { readProjectSession } from "./project-session-read";

type Registry = Pick<ProjectService, "list">;
type Hit = {
  projectId: string; projectName: string; file: string; text: string;
  source?: { sessionId: string; turnRef: string };
};


const parameters = z.object({
  project: z.string().trim().min(1).optional(),
  query: z.string().trim().min(1).optional(),
}).strict();

export function createProjectMemoryReadTool(define: Awaited<ReturnType<typeof getDefineToolFn>>,
    projects: Registry, home: () => string, canRead: () => boolean, noteRead: (projectIds: string[]) => Record<string, unknown>) {
  return define({
    name: "project_memory_read", label: "查项目记忆",
    description: "已有经验或以前的讨论会影响当前回答时，按对象或关键词查 MiBo 主机上登记项目的记忆与历史。不传参数列出登记项目名称和 ID。仅传 project 读取该项目的记忆与历史；query 可直接跨项目检索，也可限定项目。核对原话或查客户端的会话时，用 project_session_read。",
    parameters: { type: "object", additionalProperties: false, properties: {
      project: { type: "string", description: "项目 ID 或完整名称。单独填写可翻阅该项目的记忆。" },
      query: { type: "string", description: "对象、日期或关键词。多个关键词用空格分隔。" },
    } },
    async execute(_id: string, input: unknown, signal?: AbortSignal) {
      const check = () => {
        signal?.throwIfAborted();
        if (!canRead()) throw new Error("当前会话已关闭记忆。");
      };
      check();
      const { project, query } = parameters.parse(input);
      const all = projects.list();
      if (!project && !query) {
        const directory = all.map(({id,name}) => ({id,name}));
        return {content:[{type:"text" as const,text:JSON.stringify({projects:directory})}],details:{}};
      }
      const byId = all.find(item => item.id === project);
      const selected = !project ? all : byId ? [byId] : all.filter(item => item.name.toLowerCase() === project.toLowerCase());
      if (project && selected.length !== 1) throw new Error(selected.length ? "项目名有重名，请使用登记项目 ID。" : "未找到登记项目。");
      const terms = query?.toLowerCase().split(/\s+/u) ?? [];
      const dataDir = home();
      const hits: Hit[] = [];
      let unavailable = 0;
      for (const item of selected) {
        for (const history of [false, true]) {
          check();
          let body: string | null;
          try {
            const file = memoryFile(dataDir, item.id, history);
            body = history ? readMemoryHistory(file) : readDocument(file);
          } catch { unavailable++; continue; }
          if (!body) continue;
          const paragraphs = body.replace(/^# MEMORY\s*(?=\r?\n|$)/iu, "").trim().split(/\r?\n[ \t]*\r?\n/u);
          if (history) paragraphs.reverse();
          for (const paragraph of paragraphs) {
            const lower = paragraph.toLowerCase();
            if (!paragraph || !terms.every(term => lower.includes(term))) continue;
            const source = history ? projectHistorySource(paragraph) : undefined;
            if (source) {
              // A generated pointer is useful only while the original turn still belongs to this project.
              try {
                const original = await readProjectSession(projects, { action: "read_turns", project: item.id, ...source, maxChars: 200 }, signal, dataDir);
                if (!("turns" in original) || !original.turns.some(turn => turn.turnRef === source.turnRef && turn.state === "answered")) continue;
              } catch { check(); continue; }
            }
            const text = source ? paragraph.slice(0, paragraph.lastIndexOf("\n来源：")) : paragraph;
            hits.push({projectId:item.id,projectName:item.name,
              file:history?MEMORY_HISTORY_FILE:MEMORY_DOCUMENT_FILES.global,text,...(source?{source}:{})});
          }
        }
      }
      check();
      return { content: [{ type: "text" as const, text: JSON.stringify({
        hits, ...(unavailable ? { unreadableFiles: unavailable } : {}),
      }) }], details: noteRead([...new Set(hits.map(hit => hit.projectId))]) };
    },
  });
}
