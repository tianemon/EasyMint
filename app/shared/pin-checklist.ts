import {z} from "zod";

export const pinChecklistItemInputSchema=z.string().trim().min(1).max(480);
export const pinChecklistItemSchema=z.object({
  id:z.string().min(1).max(80),
  text:pinChecklistItemInputSchema,
  checked:z.boolean(),
}).strict();
export const pinChecklistItemsSchema=z.array(pinChecklistItemSchema).min(1).max(32)
  .refine(items=>new Set(items.map(item=>item.id)).size===items.length,"Duplicate checklist item ID");
export const pinChecklistSchema=z.object({items:pinChecklistItemsSchema}).strict();
export type PinChecklist=z.infer<typeof pinChecklistSchema>;

/** Editing a note cannot change its source, layout or completion state. */
export const pinEditSchema = z.object({
  revision: z.number().int().nonnegative(),
  title: z.string().trim().min(1).optional(),
  content: z.string().refine(text => !!text.trim()).optional(),
  rows: z.array(z.object({ id: z.string().min(1).optional(), text: pinChecklistItemInputSchema }).strict()).min(1).max(32).optional(),
}).strict().refine(edit => edit.title !== undefined || edit.content !== undefined || edit.rows !== undefined);
