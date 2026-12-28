import type { MiBoModule, ToolContext } from "../../main/services/mibo-agents/catalog";
import { ledgerTools } from "./tools";
import { ledger as feature } from "./manifest";
export const binding: MiBoModule<ToolContext> & { order: number } = {
  id: feature.id,
  title: feature.title,
  capability: feature.id,
  order: 40,
  tools: ({ papers, runId, notifyPapers, saveAttachment }, guard) =>
    ledgerTools(papers.ledger, runId, guard, notifyPapers, saveAttachment),
};
