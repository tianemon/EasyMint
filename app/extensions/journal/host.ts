import type { MiBoModule, ToolContext } from "../../main/services/mibo-agents/catalog";
import { journalAccess } from "../../main/services/mibo-agents/journal";
import { journal as feature } from "./manifest";
export const binding: MiBoModule<ToolContext> & { order: number } = {
  id: feature.id,
  title: feature.title,
  capability: feature.id,
  order: 10,
  tools: ({ papers, dialogues, runId, notifyPapers }, guard) =>
    journalAccess(papers, dialogues.main, runId, guard, notifyPapers),
};
