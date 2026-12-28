import type { MiBoModule, ToolContext } from "../../main/services/mibo-agents/catalog";
import { libraryTools } from "./tools";
import { library as feature } from "./manifest";
export const binding: MiBoModule<ToolContext> & { order: number } = {
  id: feature.id,
  title: feature.title,
  capability: feature.id,
  order: 30,
  tools: ({ papers, readFile, librarySnapshot }, guard) =>
    libraryTools(papers.library, readFile, librarySnapshot, guard),
};
