import { z } from "zod";

export const miBoDeviceStatusInput = z.object({}).strict();

const percent = z.number().min(0).max(100);
const bytes = z.number().int().nonnegative();
export const miBoDeviceStatus = z.object({
  platform: z.enum(["win32", "darwin", "linux"]),
  sampledAt: z.number().int().positive(),
  cpu: z.object({ usagePercent: percent.nullable(), logicalCores: z.number().int().positive().max(4096) }).strict(),
  memory: z.union([
    z.object({ totalBytes: bytes.positive(), availableBytes: bytes }).strict().refine(row => row.availableBytes <= row.totalBytes),
    z.object({ totalBytes: bytes.positive(), freeBytes: bytes }).strict().refine(row => row.freeBytes <= row.totalBytes),
  ]),
  processCpuBasis: z.enum(["recent-sample", "weighted-average", "since-start"]).optional(),
  processes: z.array(z.object({
    name: z.string().min(1).max(80).regex(/^[\p{L}\p{M}\p{N} _.+()@#&-]+$/u),
    cpuPercent: percent,
    memoryBytes: bytes,
  }).strict()).max(5),
}).strict();
export type MiBoDeviceStatus = z.infer<typeof miBoDeviceStatus>;
