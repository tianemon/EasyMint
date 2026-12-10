import {z} from "zod";

const text=z.string().trim().min(1).max(2000);
const target={id:z.uuid(),revision:z.number().int().positive()};
export const mintBotTodoChangeSchema=z.discriminatedUnion("action",[
  z.object({action:z.literal("create"),text}).strict(),
  z.object({action:z.literal("update"),...target,text:text.optional(),completed:z.boolean().optional()}).strict(),
  z.object({action:z.literal("remove"),...target}).strict(),
]).refine(change=>change.action!=="update"||change.text!==undefined||change.completed!==undefined,"请指定要更新的内容。");
export type MintBotTodoChange=z.infer<typeof mintBotTodoChangeSchema>;
export interface MintBotTodo {
  id:string; text:string; completed:boolean; revision:number; createdAt:number; updatedAt:number;
}
