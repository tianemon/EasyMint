import {pinChecklistItemsSchema} from "../../shared/pin-checklist";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { SessionManager, ToolDefinition } from "./pi-sdk";
import { editPin, getPins, setPins, dockPin, pinAssistantReply, checkPinItem, notifyPinChange, initialPinPlacement, type Pin } from "./pin-service";

/** Only a live primary conversation receives this closure. No caller-supplied project/session. */
export function createMintPinTool(manager: SessionManager, cwd: string) {
  const owner = manager.getSessionId();
  let pending: { anchor: string; edge?: Pin["edge"] } | undefined;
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
  function pin(reply: {id:string;text:string}, edge?:Pin["edge"]) {
    return pinAssistantReply(owner,reply.id,reply.text,undefined,edge).id;
  }
  const tool: ToolDefinition = {
    name:"conversation_pin",label:"会话钉住",
    description:"仅在本 Mint 会话内操作便签。需要用户决定的内容、应持续关注的报告可主动钉住；用户要求时也可使用。list 可用 query 检索助手回复全文，limit 指定预览条数（默认最近 25 条），返回匹配的回复预览和所有已有便签的 ID、标题与贴边状态；reply 钉住指定助手回复；next_reply 预约钉住本轮即将写出的最终答复，不另发一条；checklist 创建独立的可勾选清单，只列必须由用户确认或实测的短条目；贴合实际功能的实测步骤和通过标准放在本轮正文。reply、next_reply 或 checklist 可选 edge=left/right，新便签直接收成左侧或右侧贴边标签；省略则展开。dock 使用 pinId 收起或移动已有便签，可选 edge 指定方向（默认沿用已有方向，否则靠右），无需重新钉住。read 用 pinId 读取独立副本；edit 用 pinId、revision 修改已有便签的 title、content 或清单 rows，不改原消息。rows 是完整有序列表，保留项传原 id 和 text，新增只传 text，省略的项会移除；不改变留存项的勾选。check 设置单项状态，不代替实际操作或授权。",
    parameters:{type:"object",properties:{action:{type:"string",enum:["list","reply","next_reply","checklist","check","dock","read","edit"]},entryId:{type:"string"},pinId:{type:"string"},
      revision:{type:"integer",minimum:0},content:{type:"string"},
      rows:{type:"array",items:{type:"object",properties:{id:{type:"string"},text:{type:"string"}},required:["text"],additionalProperties:false}},
      itemId:{type:"string"},checked:{type:"boolean"},title:{type:"string"},edge:{type:"string",enum:["left","right"],description:"新建时贴边，或 dock 时指定目标边缘"},items:{type:"array",items:{type:"string"}},query:{type:"string"},limit:{type:"integer",minimum:1},before:{type:"string",description:"list 翻页，以此助手回复 ID 为上界"}},required:["action"],additionalProperties:false} as ToolDefinition["parameters"],
    async execute(_id, args:Record<string,unknown>) {
      assertOwner();
      const edge=args.edge;
      if(edge!==undefined&&edge!=="left"&&edge!=="right") throw new Error("便签贴边方向只能是 left 或 right");
      let result:unknown;
      switch(args.action) {
        case "list": {
          const all=replies(); const end = args.before === undefined ? all.length : all.findIndex(r=>r.id===args.before);
          if(end<0) throw new Error("未找到本会话回复");
          const term=String(args.query??"").trim().toLowerCase();
          const matches=all.slice(0,end).filter(r=>!term||r.text.toLowerCase().includes(term));
          const start=Math.max(0,matches.length-Number(args.limit??25)), page=matches.slice(start);
          const pins=getPins(owner);
          const previews=page.map(r=>{
            const from=Math.max(0,r.text.toLowerCase().indexOf(term)-60);
            return {entryId:r.id,preview:r.text.slice(from,from+Math.max(220,term.length+60))};
          });
          result={replies:previews,before:start? page[0]?.id:undefined,pins:pins.map(p=>({pinId:p.id,revision:p.revision??0,title:p.title,minimized:!!p.minimized,edge:p.edge})),checklists:pins.filter(p=>p.checklist).map(p=>({pinId:p.id,title:p.title,items:p.checklist!.items}))};break;
        }
        case "read": {
          const p = getPins(owner).find(pin=>pin.id===args.pinId);
          if (!p) throw new Error("找不到本会话便签");
          result={pinId:p.id,revision:p.revision??0,title:p.title,content:p.content,items:p.checklist?.items,sourceEntryId:p.sourceEntryId};
          break;
        }
        case "edit": {
          if (typeof args.pinId !== "string") throw new Error("需要本会话便签 ID");
          const {revision,title,content,rows}=args;
          result=editPin(owner,args.pinId,{revision,title,content,rows});
          break;
        }
        case "reply": {
          const reply=replies().find(r=>r.id===args.entryId);
          if(!reply) throw new Error("只能钉住本会话已完成的助手回复");
          result={pinned:pin(reply,edge)};break;
        }
        case "next_reply": {
          const anchor=manager.getLeafId();
          if(!anchor) throw new Error("当前会话无本轮记录");
          pending={anchor,edge};result={pending:true};break;
        }
        case "checklist": {
          const title=typeof args.title==="string"?args.title.trim():"";
          if(!title||!Array.isArray(args.items)||!args.items.length||!args.items.every(t=>typeof t==="string"&&t.trim())) throw new Error("请提供清单标题和非空条目");
          const items=pinChecklistItemsSchema.parse(args.items.map(t=>({id:randomUUID(),text:t.trim(),checked:false})));
          const id=randomUUID();
          setPins(owner,[...getPins(owner),{id,title,content:"",...initialPinPlacement(edge),createdAt:Date.now(),checklist:{items}}]); notifyPinChange(owner);
          result={pinId:id,items};break;
        }
        case "dock": {
          if(typeof args.pinId!=="string" || !args.pinId.trim()) throw new Error("需要本会话便签 ID");
          result=dockPin(owner,args.pinId,edge);break;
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
    if(reply) pin(reply,request.edge);
  }};
}
