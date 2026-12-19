import { splitMiBoProject } from "../../shared/mibo-runtime";
import type { MintBotTaskRun } from "../../shared/mintbot";
import type { MiBoDeviceDirectory } from "./mibo-modules";

type Task = Pick<MintBotTaskRun, "id" | "runId" | "parentRunId" | "projectId" | "requestId">;

export interface ExecutionContext {
  devices: MiBoDeviceDirectory;
  clientId?: string;
  sourceProject?: string;
  related: Task[];
  history: Task[];
  requestIds: string[];
  prior(ids:string[],tasks:string[]): { deviceId?:string; clients:string[] };
}

/** Use authenticated provenance only. Presence, authorization and the destination
 * are separate facts: never search for a substitute just because it is online. */
export function executionTarget(context:ExecutionContext, selection:{deviceId?:string;taskId?:string}={}) {
  const {devices,clientId,sourceProject,history}=context;
  const one=(ids:string[])=>{
    const unique=new Set(ids);
    if (unique.size>1) throw new Error("这项工作涉及多台电脑，请明确指定目标设备。");
    return ids[0];
  };
  function projectDevice(project:string) {
    const id=splitMiBoProject(project)?.deviceId ?? devices.list().find(d=>devices.sameHost?.(d.id))?.id;
    if (!id) throw new Error("此项目没有绑定可执行的电脑，请明确指定目标设备。");
    return id;
  }
  const selected=selection.taskId ? [...history].reverse().find(t=>t.id===selection.taskId) : undefined;
  if (selection.taskId && !selected) throw new Error("找不到当前对话中的原任务。");
  function fromWork() {
    const requests=new Set(selected ? [] : context.requestIds);
    const tasks=new Set<string>();
    const projects=new Set<string>();
    const seen=new Set<string>();
    for (const task of selected ? [selected] : context.related) {
      let run:Task|undefined=task;
      while (run && !seen.has(run.runId)) {
        seen.add(run.runId);
        tasks.add(run.id);
        if (run.requestId) requests.add(run.requestId);
        if (run.projectId) { projects.add(run.projectId); break; }
        const parent:string|undefined=run.parentRunId;
        run=parent ? history.find(t=>t.runId===parent) : undefined;
        if (parent && !run) throw new Error("无法核对原任务的执行电脑，请明确指定目标设备。");
      }
    }
    // A continuation has a new requestId, but its original execution computer
    // remains relevant even if the follow-up came from another device.
    for (const run of history) if (tasks.has(run.id) && run.requestId) requests.add(run.requestId);
    const prior=context.prior([...requests],[...tasks]);
    if (prior.deviceId) return prior.deviceId;
    const project=one([...projects].map(projectDevice));
    if (project) return project;
    if (!selected && sourceProject) return projectDevice(sourceProject);
    return prior.clients.find(id=>{
      const d=devices.get(id);
      // Platform is desktop-only (darwin/win32/linux); mobile has no platform.
      // A revoked device must fail closed instead of silently picking another.
      return !d || d.platform!==undefined || d.executionOnline;
    }) ?? clientId;
  }
  const id=selection.deviceId ?? fromWork();
  const target=id && devices.get(id);
  if (!target) throw new Error("未找到已配对的目标电脑，请指定电脑或检查设备配对。");
  if (!target.executionOnline) throw new Error(target.platform || !target.online
    ? "目标电脑的执行通道离线，请恢复连接。" : "这台设备只有聊天连接，请指定可执行的电脑。");
  return target;
}
