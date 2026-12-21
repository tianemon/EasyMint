import {z} from "zod";

const name=z.string().trim().min(1).max(80);
export const easyMintSshServer=z.object({
  label:name,
  host:z.string().trim().min(1).max(253).refine(host=>/^(?!-)[\w.-]+$/u.test(host)||z.ipv6().safeParse(host).success),
  user:z.string().max(64).regex(/^[a-zA-Z_][\w.-]*$/u).optional(),
  port:z.number().int().min(1).max(65535).optional(),
  platform:z.enum(["windows","linux"]).optional(), // Legacy profile hint; never used to select an installer.
}).strict();
export const easyMintSshProfile=easyMintSshServer.extend({id:z.uuid()});
export type EasyMintSshProfile=z.output<typeof easyMintSshProfile>;
export const easyMintSshAction=z.discriminatedUnion("action",[
  z.object({action:z.literal("list")}).strict(),
  z.object({action:z.literal("enable"),enabled:z.boolean()}).strict(),
  z.object({action:z.literal("read"),id:z.uuid()}).strict(),
  z.object({action:z.literal("save"),id:z.uuid().optional(),server:easyMintSshServer}).strict(),
  z.object({action:z.enum(["remove","test"]),id:z.uuid()}).strict(),
]);
export type EasyMintSshAction=z.input<typeof easyMintSshAction>;
export type EasyMintSshState={enabled:boolean;profiles:EasyMintSshProfile[]};
export type EasyMintSshResult=EasyMintSshState|{server:EasyMintSshProfile}|{tested:true;platform:"linux"|"windows"};
