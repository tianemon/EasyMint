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
    description:"管理配对设备共享的 MiBo 待办，适合记录尚待处理或确认的事项。只记录，不发通知、不触发任务、不创建定时。修改或移除需匹配当前版本，冲突时不会覆盖。",
    parameters:{type:"object",additionalProperties:false,properties:{
      action:{type:"string",enum:["list","create","update","remove"]},
      state:{description:"list 默认列出全部未完成项",type:"string",enum:["open","completed","all"]},query:{type:"string",description:"list 时按待办正文筛选，不区分大小写"},
      id:{description:"update 或 remove 的条目 ID",type:"string"},revision:{description:"目标条目的当前版本",type:"integer",minimum:1},text:{description:"新建必填，更新时可修改正文",type:"string"},
      completed:{description:"true 标为完成，false 恢复未完成",type:"boolean"},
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
