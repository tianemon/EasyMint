import type { BotHost } from "./mintbot-lifecycle";
import { z } from "zod";
import type { MintBotInputs } from "./mintbot-inputs";
import type { MintBotTimeline } from "./mintbot-timeline";
import type { TaskActivity } from "./mibo-task-activity";
import type { ProjectService } from "./project-service";
import { watchChange } from "./mintbot-follow-ups";

type CheckClient = (event: Electron.IpcMainInvokeEvent) => void;

export function registerTaskQueries(
  ipcMain: Pick<BotHost, "handle">,
  ctx: {
    botOnly: CheckClient;
    chatClient: CheckClient;
    activity: TaskActivity;
    timeline: MintBotTimeline;
    inputs: MintBotInputs;
    projects: ProjectService;
    recover: () => Promise<unknown>;
    notify: () => void;
    followUpsEnabled: () => boolean;
    onFollowUpChange: (id: string) => void;
    sessionDirectory: () => Promise<unknown>;
  },
) {
  const { botOnly, chatClient, timeline, inputs, projects, recover, notify, followUpsEnabled, sessionDirectory } = ctx;
  const { currentTasks, activityTopics, currentTopic, topicReferences } = ctx.activity;
  ipcMain.handle("mintbot:refresh-tasks", async (event) => {
    botOnly(event);
    await recover();
  });
  ipcMain.handle("mintbot:follow-ups", (event) => {
    botOnly(event);
    return followUpsEnabled() ? inputs.followUps.settingsList(followUpsEnabled()) : [];
  });
  ipcMain.handle("mintbot:follow-up-settings", (event, raw: unknown) => {
    botOnly(event);
    if (!followUpsEnabled()) throw new Error("MiBo 关注能力已停用。");
    const change = watchChange.parse(raw);
    const row = inputs.followUps.editSettings(change, followUpsEnabled());
    ctx.onFollowUpChange(row.id);
    notify();
    return row;
  });
  ipcMain.handle("mintbot:topics", (event) => {
    botOnly(event);
    return activityTopics(true).map(({ progress: _progress, ...topic }) => topic);
  });
  ipcMain.handle("mintbot:topic", async (event, raw: unknown) => {
    botOnly(event);
    const { topicId, historyLimit } = z
      .object({ topicId: z.uuid(), historyLimit: z.number().int().positive().optional() })
      .strict()
      .parse(raw);
    const topic = currentTopic(topicId);
    if (!topic) throw new Error("找不到当前对话中的主题。");
    const page = historyLimit
      ? await timeline.topicPage(topicReferences(topicId), { limit: historyLimit })
      : { messages: [], hasOlder: false };
    botOnly(event);
    return { topic, ...page };
  });
  ipcMain.handle("mintbot:tasks", async (event) => {
    chatClient(event);
    return currentTasks().map((task) => ({
      id: task.id,
      runId: task.runId,
      revision: task.revision,
      kind: task.kind,
      title: task.title,
      state: task.state,
      paused: task.paused,
      projectId: task.projectId,
      projectName: task.projectName ?? (task.projectId && projects.get(task.projectId)?.name),
      executedModel: task.executedModel,
      executedThinking: task.executedThinking,
      sessionId: task.sessionId,
      instruction: task.effectiveInstruction ?? task.instruction,
    }));
  });
  ipcMain.handle("mintbot:session-directory", async (event) => {
    botOnly(event);
    const groups = await sessionDirectory();
    botOnly(event);
    return groups;
  });
}
