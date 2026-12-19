import { randomUUID } from "node:crypto";
import { expect,it } from "vitest";
import { executionTarget, type ExecutionContext } from "./mibo-execution-target";

function setup() {
  const mac={id:randomUUID(),label:"Mac",platform:"darwin" as const,online:true,executionOnline:true};
  const win={...mac,id:randomUUID(),label:"PC",platform:"win32" as const};
  const phone={id:randomUUID(),label:"Phone",online:true,executionOnline:false};
  const list=()=>[mac,win,phone];
  const parent={id:randomUUID(),runId:randomUUID(),projectId:win.id+"/app"};
  const child={id:randomUUID(),runId:randomUUID(),parentRunId:parent.runId};
  const context:ExecutionContext={
    devices:{list,get:id=>list().find(item=>item.id===id),sameHost:id=>id===mac.id},
    clientId:mac.id,history:[parent,child],related:[child],requestIds:[],prior:()=>({clients:[]}),
  };
  return {context,mac,win,phone,parent,child};
}
it("resolves parent projects, explicit overrides, local ownership and stale task links without switching machines",()=>{
  const {context,mac,win,child}=setup();
  expect(executionTarget(context).id).toBe(win.id);
  expect(executionTarget(context,{deviceId:mac.id}).id).toBe(mac.id);
  context.related=[];
  expect(executionTarget(context,{taskId:child.id}).id).toBe(win.id);
  context.sourceProject="local";
  context.clientId=win.id;
  expect(executionTarget(context).id).toBe(mac.id);
  expect(()=>executionTarget(context,{taskId:randomUUID()})).toThrow("原任务");
  context.history=[child];
  expect(()=>executionTarget(context,{taskId:child.id})).toThrow("原任务");
});
it("never substitutes an online client for an offline bound computer or unresolved multi-PC project",()=>{
  const {context,mac,win,phone}=setup();
  context.related.push({id:randomUUID(),runId:randomUUID(),projectId:mac.id+"/other"});
  expect(()=>executionTarget(context)).toThrow("多台");
  context.related=[];
  context.prior=()=>({clients:[phone.id]});
  expect(executionTarget(context).id).toBe(mac.id);
  win.executionOnline=false;
  context.prior=()=>({clients:[phone.id,win.id]});
  expect(()=>executionTarget(context)).toThrow("离线");
  context.prior=()=>({deviceId:win.id,clients:[mac.id]});
  expect(()=>executionTarget(context)).toThrow("离线");
  context.prior=()=>({deviceId:randomUUID(),clients:[mac.id]});
  expect(()=>executionTarget(context)).toThrow("配对");
});

it("retains a task's original device across revisions and follows an explicitly rebound task",()=>{
  const {context,mac,win}=setup();
  const id=randomUUID(),first=randomUUID(),second=randomUUID();
  context.history=[{id,runId:randomUUID(),requestId:first},{id,runId:randomUUID(),requestId:second}];
  context.prior=(requests,tasks)=>{
    expect(tasks).toEqual([id]);
    expect(requests).toContain(first);
    return {clients:[win.id,mac.id]};
  };
  expect(executionTarget(context,{taskId:id}).id).toBe(win.id);
  context.prior=()=>({deviceId:mac.id,clients:[win.id]});
  expect(executionTarget(context,{taskId:id}).id).toBe(mac.id);
});
