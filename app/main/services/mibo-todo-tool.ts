import {z} from "zod";
import {mintBotTodoChangeSchema,type MintBotTodo,type MintBotTodoChange} from "../../shared/mintbot-todo";
import type {ToolDefinition} from "./pi-sdk";

type TodoPort={list():MintBotTodo[];mutate(change:MintBotTodoChange):MintBotTodo|null};
const listInput=z.object({action:z.literal("list"),state:z.enum(["open","completed","all"]).default("open"),
  query:z.string().trim().optional()}).strict();
const result=(value:unknown)=>({content:[{type:"text" as const,text:JSON.stringify(value)}],details:{}});

/** 给 MiBo 主 Agent 的待办工具。待办不是定时任务，不会启动工作或发通知。 */
export function miboTodoTool(todos:TodoPort,guard:()=>void,onChanged:()=>void):ToolDefinition {
  return {
    name:"mibo_todo",label:"MiBo 待办",
    description:"持久查看和编辑当前 MiBo 主机的待办，用户在各配对设备的待办页可以查看和编辑。用户说先记下、以后再做，未指定提醒或执行时间时用此处；也可主动记下需要用户处理或确认的具体事项。list 查看（默认列出全部未完成项，可按状态和 query 关键词筛选）；创建前先看有没有同一件事，已有就 update。create 填 text；update 或 remove 用列表的 id 和 revision，更新可改 text 或 completed；只在用户明确要移除时使用 remove。条目冲突就重读，不覆盖新版本。这里只记录，不发通知、不触发任务、不创建定时；明确要求何时提醒或执行时用定时工具。",
    parameters:{type:"object",additionalProperties:false,properties:{
      action:{type:"string",enum:["list","create","update","remove"]},
      state:{type:"string",enum:["open","completed","all"]},query:{type:"string",description:"list 时按待办正文筛选，不区分大小写"},
      id:{type:"string"},revision:{type:"integer",minimum:1},text:{type:"string"},
      completed:{type:"boolean"},
    },required:["action"]},
    async execute(_id,raw,signal){
      signal?.throwIfAborted();guard();
      if(typeof raw==="object"&&raw!==null&&"action" in raw&&raw.action==="list"){
        const {state,query}=listInput.parse(raw);
        const term=query?.toLowerCase();
        const matches=todos.list().filter(row=>(state==="all" || row.completed===(state==="completed"))
          && (!term || row.text.toLowerCase().includes(term)));
        return result({items:matches,total:matches.length});
      }
      const change=mintBotTodoChangeSchema.parse(raw);
      const item=todos.mutate(change);
      onChanged();
      return result(change.action==="remove"?{removed:true,id:change.id}:{item});
    },
  };
}
