import { z } from "zod";

export const ordinaryExportPathInput = z.object({
  location: z.string().min(1).max(2048),
  relative: z.string().min(1).max(1024),
}).strict();
export type OrdinaryExportPath = z.infer<typeof ordinaryExportPathInput>;

export const ordinaryReadPathInput = ordinaryExportPathInput.extend({
  lines: z.number().int().min(1).max(1000).optional(),
});
export type OrdinaryReadPath = z.infer<typeof ordinaryReadPathInput>;
