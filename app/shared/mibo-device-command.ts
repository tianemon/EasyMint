import { z } from "zod";

export const deviceCommandInput = z.object({
  command: z.string().min(1).refine(value => !!value.trim() && !value.includes("\0")),
  cwd: z.string().min(2).max(4096).refine(value => !value.includes("\0")).optional(),
  project: z.string().min(1).max(500).optional(),
  timeoutMs: z.number().int().min(100).max(300_000).default(60_000),
}).strict();
export const deviceLogInput=z.object({logRef:z.uuid(),query:z.string().optional(),offset:z.number().int().nonnegative().optional(),maxChars:z.number().int().positive().optional()}).strict();
export const deviceCommandRequest=z.union([deviceCommandInput,deviceLogInput]);
export const deviceCommandResult = z.object({
  code: z.number().int().nullable(), stdout: z.string(), stderr: z.string(),
  logs:z.array(z.object({stream:z.string(),ref:z.uuid(),bytes:z.number()})).optional(),
  notice:z.string().optional(),nextOffset:z.number().optional(),
  truncated: z.boolean(), platform: z.string(), cwd: z.string(), timedOut: z.boolean(),
}).strict();
