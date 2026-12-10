// @vitest-environment happy-dom
import {act,createElement} from "react";
import {createRoot} from "react-dom/client";
import {it,expect,vi} from "vitest";
import {MintBotWindow} from "./MintBot";
import type {MiBoHostUpdate} from "@shared/mibo-runtime";
import type {MintBotTodo,MintBotTodoChange} from "@shared/mintbot-todo";

it.each(["win32","darwin"])("on %s uses the project planning editor for a distinct MiBo-owned durable list; routes manual changes to the remote and refreshes agent edits",async(platform)=>{
 vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
 const prev=window.electronAPI,events=new Set<()=>void>();let capable=true,connected=true,needsModel=false;
 let rows:MintBotTodo[]=[{id:"todo-1",revision:1,text:"第一条",completed:false,createdAt:1,updatedAt:1}];
 const listTodos=vi.fn(async()=>rows.map(r=>({...r})));
 const mutateTodo=vi.fn(async(c:MintBotTodoChange)=>{
   if(c.action==="create"){const row={id:"todo-2",revision:1,text:c.text,completed:false,createdAt:2,updatedAt:2};rows.push(row);return row;}
   const row=rows.find(r=>r.id===c.id)!;if(row.revision!==c.revision)throw Error("待办已修改，请重新核对");
   if(c.action==="remove"){rows=rows.filter(r=>r.id!==c.id);return null;}
   Object.assign(row,{text:c.text??row.text,completed:c.completed??row.completed,revision:row.revision+1});return {...row};
 });
 let onHostUpdate:((offer?:MiBoHostUpdate)=>void)|undefined;
 const api={availability:async()=>({enabled:true,link:{mode:"remote",state:connected?(needsModel?"needs-model":"connected"):"offline",instanceId:"host1"}}),
   view:async()=>({generation:"g",profile:{name:"MiBo",style:"maid"},messages:[],sequence:1,replyCount:0,hasOlder:false,busy:false,draftAttachments:[],supportsTodos:capable}),
   listTodos,mutateTodo,onHostUpdate:(fn:(offer?:MiBoHostUpdate)=>void)=>{onHostUpdate=fn;return ()=>{onHostUpdate=undefined;};},onChange:(f:()=>void)=>{events.add(f);return ()=>events.delete(f);},activity:async()=>{}};
 Object.assign(window,{electronAPI:{platform,win:{isMaximized:async()=>false,onMaximizedChanged:()=>()=>{}},mintBot:api}});
 const host=document.createElement("div");document.body.append(host);const root=createRoot(host);
 const dialog=()=>document.querySelector('[role="dialog"][aria-label="待办"]')!;
 const btn=(sel:string)=>dialog().querySelector<HTMLButtonElement>(sel)!;
 const click=async(el:HTMLElement)=>act(async()=>el.click());
 const input=async(el:HTMLInputElement,value:string)=>act(async()=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")!.set!.call(el,value);el.dispatchEvent(new Event("input",{bubbles:true}));});
 const change=async()=>act(async()=>{events.forEach(f=>f());});
 try{
   await act(async()=>root.render(createElement(MintBotWindow)));
   const trigger=host.querySelector<HTMLButtonElement>('button[aria-label="待办"]')!;
   expect(trigger.closest(".mintbot-header-actions")).not.toBeNull();
   expect(host.querySelector('.input-card button[aria-label="待办"]')).toBeNull();
   await click(trigger);
   expect(dialog().textContent).toContain("第一条");
   await click(btn('[role="checkbox"]'));expect(mutateTodo).toHaveBeenLastCalledWith({action:"update",id:"todo-1",revision:1,completed:true},"host1");
   await click(btn('[aria-label="编辑"]'));await input(dialog().querySelector('input[aria-label="编辑"]')!,"新标题");
   await click([...dialog().querySelectorAll("button")].find(b=>b.textContent==="保存")!);expect(rows[0]?.text).toBe("新标题");
   await input(dialog().querySelector("input[placeholder]")!,"云端事项");await click([...dialog().querySelectorAll("button")].find(b=>b.textContent==="添加")!);
   expect(rows[1]?.text).toBe("云端事项");
   await click(btn('[aria-label="编辑"]'));await input(dialog().querySelector('input[aria-label="编辑"]')!,"本地草稿");
   rows[0]!.text="MiBo 刚编辑";rows[0]!.revision++;await change();
   await click([...dialog().querySelectorAll("button")].find(b=>b.textContent==="保存")!);
   expect(dialog().querySelector('[role="alert"]')?.textContent).toContain("已修改");expect(rows[0]!.text).toBe("MiBo 刚编辑");
   await click([...dialog().querySelectorAll("button")].find(b=>b.textContent==="取消")!);expect(dialog().textContent).toContain("MiBo 刚编辑");
   await click(btn('[aria-label="删除"]'));expect(rows.map(r=>r.text)).toEqual(["云端事项"]);
   await click(trigger);expect(dialog()).toBeNull();
   capable=false;await change();listTodos.mockClear();
   await click(trigger);
   expect(dialog().querySelector('[role="status"]')?.textContent).toContain("当前 MiBo 主机暂不支持待办");
   const updateLink=()=>[...dialog().querySelectorAll("button")].find(button=>button.textContent==="查看主机更新");
   expect(updateLink()).toBeUndefined();
   const offer={instanceId:"host1",current:"1.9.0",available:"1.9.1",actionable:true,detail:"mibo.update.restart"};
   await act(async()=>onHostUpdate?.({...offer,instanceId:"previousHost"}));expect(updateLink()).toBeUndefined();
   await act(async()=>onHostUpdate?.({...offer,actionable:false}));expect(updateLink()).toBeUndefined();
   await act(async()=>onHostUpdate?.(offer));expect(updateLink()).toBeTruthy();
   await act(async()=>onHostUpdate?.(undefined));expect(updateLink()).toBeUndefined();
   expect(dialog().querySelector("input")).toBeNull();expect(listTodos).not.toHaveBeenCalled();
   connected=false;await change();
   expect(dialog().querySelector('[role="status"]')?.textContent).toContain("连接 MiBo");
   connected=true;capable=true;Object.assign(api,{listTodos:undefined});await change();
   expect(dialog().querySelector('[role="status"]')?.textContent).toContain("重启到新版 EasyMint");
   Object.assign(api,{listTodos});await change();
   expect(dialog().textContent).toContain("云端事项");
   // A write may finish while the toolbar is offline (same paired installation).
   let finish!:()=>void;
   mutateTodo.mockImplementationOnce(async()=>{await new Promise<void>(r=>{finish=r;});return null;});
   await input(dialog().querySelector("input[placeholder]")!,"确认保存");
   await click([...dialog().querySelectorAll("button")].find(b=>b.textContent==="添加")!);
   connected=false;await change();
   await act(async()=>finish());
   connected=true;needsModel=true;await change();
   expect(dialog().querySelector<HTMLInputElement>("input[placeholder]")?.value).toBe("");
   expect(btn('[role="checkbox"]').disabled).toBe(false);
   await click(btn('[role="checkbox"]'));expect(rows[0]?.completed).toBe(true);
   await act(async()=>document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape"})));
   expect(dialog()).toBeNull();
 }finally{await act(async()=>root.unmount());host.remove();Object.assign(window,{electronAPI:prev});vi.unstubAllGlobals();}
});
