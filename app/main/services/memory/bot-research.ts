import { z } from "zod";

export const botResearchSubject = z.object({
  title: z.string().trim().min(1),
  condition: z.string().trim().min(1),
  baseline: z.string().trim().min(1),
  decision: z.string().trim().min(1),
  sources: z.array(z.url({ protocol: /^https?$/ })).default([]),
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
