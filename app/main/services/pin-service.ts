/**
 * Pin Service — 内容便签持久化
 *
 * 存储：~/.easymint/session-pins.json → Record<sessionId, Pin[]>
 *
 * ⚠️ 与 `pinned-sessions.json` 区分：本文件存会话内的「内容便签」；
 *    会话置顶（列表排序）在 `pinned-sessions.json`，由 session-service 维护。
 * 便签数量少（个位数），每次变更全量覆盖写；空数组时删除该会话 key。
 */

import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import {pinEditSchema, pinChecklistItemsSchema, type PinChecklist} from "../../shared/pin-checklist";
import {randomUUID} from "node:crypto";
import path from "node:path";
import { emHome } from "../utils/paths";

const pinsPath = () => path.join(emHome(), "session-pins.json");

export interface Pin {
  id: string;
  sourceEntryId?: string;
  revision?: number;
  originalContent?: string;
  checklist?: PinChecklist;
  content: string;
  title: string;
  x: number; // -1 = 未定位（渲染层分配默认位置）
  y: number;
  width?: number;  // 缺省 320
  height?: number; // 缺省 auto（内容撑开）
  colorIdx?: number;    // 调色板索引 0-7
  minimized?: boolean;  // true = 贴纸态
  edge?: "left" | "right"; // 吸附边（minimized 时有效）
  createdAt: number;
}

function ensureDir(): void {
  mkdirSync(emHome(), {recursive:true});
}

function readJson<T>(filePath: string, fallback: T): T {
  try {
    if (existsSync(filePath)) return JSON.parse(readFileSync(filePath, "utf-8"));
  } catch { /* 用户手改 JSON 导致解析失败 → 回退默认值 */ }
  return fallback;
}

function writeJson(filePath: string, data: unknown): void {
  ensureDir();
  writeFileSync(filePath, JSON.stringify(data, null, 2));
}

export function getPins(sessionId: string): Pin[] {
  const all = readJson<Record<string, Pin[]>>(pinsPath(), {});
  return all[sessionId] || [];
}

export function setPins(sessionId: string, pins: Pin[]): void {
  const all = readJson<Record<string, Pin[]>>(pinsPath(), {});
  if (pins.length === 0) delete all[sessionId];
  else all[sessionId] = pins;
  writeJson(pinsPath(), all);
}

let changed: ((sessionId:string)=>void)|undefined;
export function onPinChange(fn:(sessionId:string)=>void):void { changed=fn; }
export function notifyPinChange(sid:string):void { changed?.(sid); }
export function checkPinItem(sid:string,id:string,itemId:string,checked:boolean) {
  if(typeof checked!=="boolean") throw new Error("无效的确认状态");
  const pins=getPins(sid), checklist=pins.find(p=>p.id===id)?.checklist, item=checklist?.items.find(i=>i.id===itemId);
  if(!item||!checklist)throw new Error("找不到本会话清单项");
  const changed=item.checked!==checked;
  if(changed){item.checked=checked;setPins(sid,pins);notifyPinChange(sid);}
  return {changed,checklist};
}

export function editPin(sid: string, pinId: string, input: unknown) {
  const edit = pinEditSchema.parse(input);
  const pins = getPins(sid);
  const pin = pins.find(p => p.id === pinId);
  if (!pin) throw new Error("找不到本会话便签");
  if ((pin.revision ?? 0) !== edit.revision) throw new Error("PIN_CONFLICT: 便签已更新，请重新读取");
  if (edit.title !== undefined) pin.title = edit.title;
  if (edit.content !== undefined) {
    if (pin.checklist) throw new Error("请使用 rows 编辑清单");
    pin.originalContent ??= pin.content;
    pin.content = edit.content;
  }
  if (edit.rows) {
    if (!pin.checklist) throw new Error("此便签不是清单");
    const old = new Map(pin.checklist.items.map(item => [item.id, item]));
    pin.checklist.items = pinChecklistItemsSchema.parse(edit.rows.map(({id, text}) => {
      if (!id) return {id:randomUUID(), text, checked:false};
      const item = old.get(id);
      if (!item) throw new Error("找不到本清单条目");
      return {...item, text};
    }));
  }
  pin.revision = edit.revision + 1;
  setPins(sid, pins);
  notifyPinChange(sid);
  return {pinId, revision:pin.revision, items:pin.checklist?.items};
}

/** Layout saves from older UI snapshots must not overwrite freshly arrived model pins/checks. */
export function savePinLayout(sid:string,incoming:Pin[]) {
  if (!Array.isArray(incoming)) throw new Error("无效的便签布局");
  const edits = new Map(incoming.map(p=>[p.id,p]));
  const pins=getPins(sid).map(p=>{
    const edit=edits.get(p.id); if(!edit) return p;
    const result={...p};
    for(const k of ["x","y","width","height","colorIdx","z"] as const) {
      const n=(edit as Pin & {z?:number})[k];
      if(typeof n==="number" && Number.isFinite(n)) Object.assign(result,{[k]:n});
    }
    if(typeof edit.minimized==="boolean") result.minimized=edit.minimized;
    if(edit.edge==="left"||edit.edge==="right") result.edge=edit.edge; else delete result.edge;
    return result;
  });
  setPins(sid,pins);
}
export function dockPin(sid: string, id: string, edge?: NonNullable<Pin["edge"]>) {
  const pins = getPins(sid);
  const pin = pins.find(p => p.id === id);
  if (!pin) throw new Error("找不到本会话便签");
  const side = edge ?? pin.edge ?? "right";
  if (!pin.minimized || pin.edge !== side) {
    pin.minimized = true;
    pin.edge = side;
    setPins(sid, pins);
    notifyPinChange(sid);
  }
  return { pinId: id, minimized: true, edge: side };
}

export function removePin(sid:string,id:string) {
  const pins=getPins(sid); if(!pins.some(p=>p.id===id))return;
  setPins(sid,pins.filter(p=>p.id!==id));notifyPinChange(sid);
}

export function initialPinPlacement(edge?: Pin["edge"]) {
  return {x:-1,y:-1,...(edge ? {edge,minimized:true as const} : {})};
}

export function pinAssistantReply(sid:string,entryId:string,fullText:string,excerpt?:string,edge?:Pin["edge"]) {
  const content=excerpt?.trim() || fullText.trim();
  if(!content || !fullText.includes(content))throw new Error("选区不是该回复的连续原文，可改为钉住整条回复");
  const pins=getPins(sid);
  const prior=pins.find(p=>!p.checklist && (p.originalContent ?? p.content)===content && (!p.sourceEntryId||p.sourceEntryId===entryId));
  if(prior)return {id:prior.id,alreadyPinned:true};
  const id=randomUUID();
  setPins(sid,[...pins,{id,sourceEntryId:entryId,title:content.split("\n")[0]!.replace(/^#+\s*/, "").slice(0,20),content,...initialPinPlacement(edge),createdAt:Date.now()}]);
  notifyPinChange(sid);return {id,alreadyPinned:false};
}
