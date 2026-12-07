import path from "node:path";
import { emHome } from "../../utils/paths";
import type { AgentService } from "../agent-service";
import { localMintBotProjectReader } from "../mintbot-history-mcp";
import { registerBotHost } from "../mintbot-lifecycle";
import { createBotRuntime, type HeadlessMintBotPort, type MintBotDevice } from "../mintbot-service";
import type { ProjectService } from "../project-service";
import type { RunScheduledChat, ScheduledTasks } from "../schedule/service";
import type { SessionCoordinator } from "../session-coordinator";
import type { Store } from "../store";

export function registerMintBot(
  store: Store,
  coordinator: SessionCoordinator,
  projects: ProjectService,
  agents: AgentService,
  rendererUrl: string,
  preload: string,
  device: MintBotDevice = { projectHistory: localMintBotProjectReader(projects) },
  schedules?: ScheduledTasks,
  headless?: HeadlessMintBotPort,
): RunScheduledChat {
  let schedule: RunScheduledChat | undefined;
  registerBotHost(path.join(emHome(), "mintbot"), host => {
    const runtime = createBotRuntime(host, store, coordinator, projects, agents, rendererUrl, preload, device, schedules, headless);
    schedule = runtime.schedule;
    return runtime;
  });
  return async (task, run) => {
    if (!schedule) throw new Error("MiBo 的会话入口不可用。");
    return schedule(task, run);
  };
}
