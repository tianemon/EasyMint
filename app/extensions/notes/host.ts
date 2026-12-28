import type { MiBoModule, ToolContext } from "../../main/services/mibo-agents/catalog";
import { noteTool } from "./tools";
import { notes as feature } from "./manifest";
export const binding: MiBoModule<ToolContext> & { order: number } = {
  id: feature.id,
  title: feature.title,
  capability: feature.id,
  order: 50,
  guard: (ctx) => ctx.checkNotes(),
  tools: ({ papers, runId, notifyPapers }, guard) => [noteTool(papers, runId, guard, notifyPapers)],
};
