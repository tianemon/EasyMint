import { z } from "zod";

export const botResearchSubject = z.object({
  title: z.string().trim().min(1).max(120),
  condition: z.string().trim().min(1).max(1200),
  baseline: z.string().trim().min(1).max(1200),
  decision: z.string().trim().min(1).max(500),
  sources: z.array(z.url({ protocol: /^https?$/ })).max(3).default([]),
});

export type BotResearchSubject = z.infer<typeof botResearchSubject>;
type Reference = { id: string; version: number };
export type BotResearchNote = BotResearchSubject & Reference & { automatic: boolean };
export type BotResearchEdit =
  | { action: "track"; subject: BotResearchSubject; sourceRef: string; existing?: Reference }
  | { action: "close"; existing: Reference };

/** Memory reads conversation evidence; the notebook owns the resulting research state. */
export interface BotResearchNotebook {
  notes(): BotResearchNote[];
  apply(edits: BotResearchEdit[]): boolean;
}
