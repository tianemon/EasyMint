import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import {z} from "zod";

const generation = z.union([z.literal("initial"), z.uuid()]);
const configuration = z.object({enabled:z.boolean(),generation,purge:generation.optional()});
export type BotConfiguration = z.infer<typeof configuration>;

export function botDirectory(base:string, id:string) {
  return generation.parse(id)==="initial" ? base : path.join(base,"conversations",id);
}

export function botConfiguration(base:string):BotConfiguration {
  const file=path.join(base,"control.json");
  return existsSync(file) ? configuration.parse(JSON.parse(readFileSync(file,"utf8"))) : {enabled:true,generation:"initial"};
}

export function currentBotDirectory(base:string) { return botDirectory(base,botConfiguration(base).generation); }
