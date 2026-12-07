import path from "node:path";
import type { MintBotSessionGroup, MintBotTaskRun } from "../../shared/mintbot";
import type { ProjectService } from "./project-service";
import { getSessionManagerClass } from "./pi-sdk";
import { resolveHome } from "../utils/paths";
import { listProjectSessionDrafts } from "./project-session-drafts";

export async function mintBotSessionDirectory(options: {
  sessionFile: string;
  childDirectory: string;
  botName: string;
  projects: Pick<ProjectService,"list">;
  tasks: MintBotTaskRun[];
  running(sessionId:string): boolean;
  followed?(runId:string): boolean;
  signal?: AbortSignal;
}): Promise<MintBotSessionGroup[]> {
  const SM = await getSessionManagerClass();
  const mainDirectory = path.dirname(options.sessionFile);
  const [ordinary, mainSessions, children] = await Promise.all([
    SM.listAll(undefined, options.signal),
    SM.listAll(mainDirectory, undefined, options.signal),
    SM.listAll(options.childDirectory, undefined, options.signal),
  ]);
  const main = mainSessions.find(session => session.path === options.sessionFile);
  const tasks = new Map<string,MintBotTaskRun>();
  for (const task of options.tasks) {
    if ((task.kind === "work" || task.kind === "research") && task.agentId) {
      tasks.set(`${task.kind}-${task.agentId}.jsonl`,task);
    }
  }
  const bot: MintBotSessionGroup = { id: "mintbot", name: options.botName,
    sessions: [{ id: main?.id ?? "mintbot", kind: "main", title: options.botName }] };
  for (const session of children) {
    const name = path.basename(session.path);
    const task = tasks.get(name);
    if (!task && !/^(?:research|work)-.+\.jsonl$/u.test(name)) continue;
    bot.sessions.push({id:session.id,kind:"temporary",title:task?.title ?? session.name ?? session.firstMessage.slice(0,80),
      taskId:task?.id,state:task?.state});
    tasks.delete(name);
  }
  for (const task of tasks.values()) {
    bot.sessions.push({id:task.agentId!,kind:"temporary",title:task.title,state:task.state,taskId:task.id});
  }
  const groups = new Map<string,MintBotSessionGroup>();
  for (const project of options.projects.list()) {
    if (!project.exists) continue;
    groups.set(path.resolve(resolveHome(project.path)),{id:project.id,name:project.name,projectId:project.id,sessions:[]});
  }
  for (const session of ordinary) {
    if (!session.cwd) continue;
    const group = groups.get(path.resolve(session.cwd));
    if (!group) continue;
    const task = options.tasks.find(item => item.trackedSession && item.projectId === group.projectId && item.sessionId === session.id &&
      options.followed?.(item.runId));
    const state = options.running(session.id) ? "running" : "idle";
    group.sessions.push({id:session.id,kind:"development",title:session.name || session.firstMessage.slice(0,80),state,taskId:task?.id});
  }
  for (const [cwd,group] of groups) {
    const listed = new Set(group.sessions.map(session => session.id));
    for (const draft of listProjectSessionDrafts(cwd)) {
      if (!listed.has(draft.id)) group.sessions.push({id:draft.id,kind:"development",title:draft.title,state:"recorded"});
    }
  }
  return [bot,...groups.values()];
}
