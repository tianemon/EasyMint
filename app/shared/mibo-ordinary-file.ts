import { z } from "zod";

export const ordinaryExportPathInput = z.object({
  location: z.string().min(1).max(2048),
  relative: z.string().min(1).max(1024),
}).strict();
export type OrdinaryExportPath = z.infer<typeof ordinaryExportPathInput>;

export const textRangeFields={
  query:z.string().optional(), offset:z.number().int().nonnegative().optional(),maxChars:z.number().int().positive().optional(),
};
export const ordinaryTextResult=z.object({name:z.string(),text:z.string(),truncated:z.boolean(),
  offset:z.number().optional(),nextOffset:z.number().optional(),total:z.number().optional(),notice:z.string().optional()});
export const ordinaryReadPathInput = ordinaryExportPathInput.extend({
  ...textRangeFields,
  lines: z.number().int().min(1).max(1000).optional(),
});
export type OrdinaryReadPath = z.infer<typeof ordinaryReadPathInput>;
