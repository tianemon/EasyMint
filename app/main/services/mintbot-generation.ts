import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";

const generation = z.uuid();
const configuration = z.object({ enabled: z.boolean(), generation, purge: generation.optional() });
export type BotConfiguration = z.infer<typeof configuration>;

export function botDirectory(base: string, id: string): string {
  return path.join(base, "mintbot_" + generation.parse(id));
}

export function botSessionFile(base: string, id: string): string {
  return botDirectory(base, id) + ".jsonl";
}

export function botTaskFile(base: string, id: string): string {
  return path.join(botDirectory(base, id), "tasks.json");
}

export function botChildSessionFile(base: string, id: string, kind: "research" | "work" | "parent", agentId: string): string {
  return path.join(botDirectory(base, id), `${kind}-${generation.parse(agentId)}.jsonl`);
}

export function botConfiguration(base: string): BotConfiguration | undefined {
  const file = path.join(base, "control.json");
  return existsSync(file) ? configuration.parse(JSON.parse(readFileSync(file, "utf8"))) : undefined;
}
