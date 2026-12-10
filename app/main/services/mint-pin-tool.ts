import {pinChecklistItemsSchema} from "../../shared/pin-checklist";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { SessionManager, ToolDefinition } from "./pi-sdk";
import { getPins, setPins, pinAssistantReply, checkPinItem, notifyPinChange } from "./pin-service";

/** Only a live primary conversation receives this closure. No caller-supplied project/session. */
export function createMintPinTool(manager: SessionManager, cwd: string) {
  const owner = manager.getSessionId();
  let pending: { anchor: string } | undefined;
  function assertOwner() {
    if (manager.getSessionId() !== owner || path.resolve(manager.getCwd()) !== path.resolve(cwd))
      throw new Error("会话或项目已切换");
  }
  function replies() {
    return manager.getBranch().flatMap(e => {
      if (e.type !== "message" || e.message.role !== "assistant" || e.message.stopReason !== "stop") return [];
      const text = e.message.content.flatMap(c => c.type === "text" ? [c.text] : []).join("\n").trim();
      return text ? [{ id: e.id, text }] : [];
    });
  }
  function pin(reply: {id:string;text:string}) {
    return pinAssistantReply(owner,reply.id,reply.text).id;
  }
  const tool: ToolDefinition = {
    name:"conversation_pin",label:"会话钉住",
    description:"仅在本 Mint 会话内操作便签。需要用户决定的内容、应持续关注的报告可主动钉住；用户要求时也可使用。list 返回本会话助手回复 ID 与已有清单；reply 钉住指定助手回复；next_reply 预约钉住本轮即将写出的最终答复，不另发一条；checklist 创建独立的可勾选清单，check 设置其中一项已确认或未确认，不代替实际操作。",
    parameters:{type:"object",properties:{action:{type:"string",enum:["list","reply","next_reply","checklist","check"]},entryId:{type:"string"},pinId:{type:"string"},itemId:{type:"string"},checked:{type:"boolean"},title:{type:"string"},items:{type:"array",items:{type:"string"}},before:{type:"string",description:"list 翻页，以此助手回复 ID 为上界"}},required:["action"],additionalProperties:false} as ToolDefinition["parameters"],
    async execute(_id, args:Record<string,unknown>) {
      assertOwner();
      let result:unknown;
      switch(args.action) {
        case "list": {
          const all=replies(); const end = args.before === undefined ? all.length : all.findIndex(r=>r.id===args.before);
          if(end<0) throw new Error("未找到本会话回复");
          const start=Math.max(0,end-25), page=all.slice(start,end);
          result={replies:page.map(r=>({entryId:r.id,preview:r.text.slice(0,220)})),before:start? page[0]?.id:undefined,checklists:getPins(owner).filter(p=>p.checklist).map(p=>({pinId:p.id,title:p.title,items:p.checklist!.items}))};break;
        }
        case "reply": {
          const reply=replies().find(r=>r.id===args.entryId);
          if(!reply) throw new Error("只能钉住本会话已完成的助手回复");
          result={pinned:pin(reply)};break;
        }
        case "next_reply": {
          const anchor=manager.getLeafId();
          if(!anchor) throw new Error("当前会话无本轮记录");
          pending={anchor};result={pending:true};break;
        }
        case "checklist": {
          const title=typeof args.title==="string"?args.title.trim():"";
          if(!title||!Array.isArray(args.items)||!args.items.length||!args.items.every(t=>typeof t==="string"&&t.trim())) throw new Error("请提供清单标题和非空条目");
          const items=pinChecklistItemsSchema.parse(args.items.map(t=>({id:randomUUID(),text:t.trim(),checked:false})));
          const id=randomUUID();
          setPins(owner,[...getPins(owner),{id,title,content:"",x:-1,y:-1,createdAt:Date.now(),checklist:{items}}]); notifyPinChange(owner);
          result={pinId:id,items};break;
        }
        case "check": {
          if(typeof args.checked!=="boolean"||typeof args.pinId!=="string"||typeof args.itemId!=="string") throw new Error("需要清单、条目 ID 与确认状态");
          checkPinItem(owner,args.pinId,args.itemId,args.checked); result={checked:args.checked};break;
        }
        default: throw new Error("不支持的便签操作");
      }
      return {content:[{type:"text",text:JSON.stringify(result)}],details:{}};
    },
  };
  return {tool, clear:()=>{pending=undefined;}, finish(){
    const request=pending; pending=undefined;
    if(!request) return;
    assertOwner();
    const branch=manager.getBranch(), start=branch.findIndex(e=>e.id===request.anchor);
    if(start<0) return;
    const tail=branch.slice(start+1).filter(e=>e.type==="message");
    const last=tail.at(-1);
    if(!last || tail.some(e=>e.message.role==="user")) return;
    const reply=replies().find(r=>r.id===last.id);
    if(reply) pin(reply);
  }};
}
