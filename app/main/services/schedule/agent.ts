import { existsSync, mkdirSync, realpathSync } from "node:fs";
import path from "node:path";
import type { ScheduledTask } from "../../../shared/scheduled-tasks";
import { resolveThinkingLevel, type ThinkingLevelValue } from "../../../shared/thinking-levels";
import { emAgentDir } from "../../utils/paths";
import { maskSecrets } from "../../utils/secret-mask";
import { backgroundShellRegistry } from "../background-shell/registry";
import { createWebTools } from "../builtin-mcp";
import { permissionService } from "../permission/agent-permission-service";
import { getActiveModel, getModelRuntime } from "../pi-init";
import { supportedThinkingLevelsOfSpec } from "../pi-init-static";
import { createPiSession, disposePiSession, resumePiSession } from "../pi-session";
import type { ProjectDirectory } from "../project-directory";
import { revokeWindowsExecutionOwners } from "../sandbox/windows-execution-manager";
import type { Store } from "../store";
import { scheduledInstruction, scheduledReply } from "./conversation";
import type { ScheduledExecution, ScheduledExecutionResult } from "./service";
import { createImportantUpdateTool } from "./tool";

export async function runIndependentScheduledSession(store: Store, root: string, task: ScheduledTask, run: ScheduledExecution,
  target: () => ProjectDirectory, previousSession?: string, allowWeb = () => true): Promise<ScheduledExecutionResult> {
  const { signal } = run;
  const { cwd } = target();
  const runtime = await getModelRuntime(store);
  const model = task.model ? (await runtime.getAvailable(task.model.provider, { signal }))
    .find(model => model.id === task.model?.id) : await getActiveModel(store);
  if (!model) throw new Error("定时计划的模型不可用，请检查模型配置。");
  const sessionDir = path.join(root, "sessions", task.id);
  mkdirSync(sessionDir, { recursive: true, mode: 0o700 });
  const resumeSessionFile = previousSession && existsSync(previousSession) ? previousSession : undefined;
  if (resumeSessionFile && path.dirname(realpathSync.native(resumeSessionFile)) !== realpathSync.native(sessionDir)) {
    throw new Error("定时计划的历史会话位置已变化。");
  }
  // Unattended execution uses the existing workspace sandbox, also respecting a global read-only mode.
  const mode = () => store.getSettings().chatPermissionMode === "readonly" ? "readonly" : "standard";
  const owner = `scheduled-${task.id}`;
  const authorize = permissionService.createCanUseTool(owner, cwd, undefined, mode);
  let important = false;
  const classify = task.notification === "important" ? await createImportantUpdateTool(() => {
    signal.throwIfAborted();
    important = true;
  }) : undefined;
  const extraTools = [
    ...(mode() === "readonly" || !allowWeb() ? [] : await createWebTools({ cancellableWeb: true })),
    ...(classify ? [classify] : []),
  ];
  target();
  const options = {
    cwd, sessionDir, resumeSessionFile, agentDir: emAgentDir(), store, model, deliveryMode: "task" as const,
    thinkingLevel: resolveThinkingLevel(task.thinking ?? store.getSettings().chatThinkingLevel ?? "medium", supportedThinkingLevelsOfSpec(model)) as ThinkingLevelValue,
    getPermissionMode: mode, extraTools, executionOwner: owner,
    systemPrompt: "你在 EasyMint 的本机定时会话中执行用户登记的本次计划。按本次说明与工作区规则推进，核对结果并写明结论、证据及阻塞。旧会话供本次比较与参考，以最新说明为准。后台没有等待用户输入的界面，需要用户决定的事在报告中说明。",
    canUseTool: (async (name, input, options) => {
      target();
      if (name === classify?.name) return { behavior: "allow" };
      const decision = await authorize(name, input, options);
      target();
      if (decision.behavior === "allow" && decision.executionPolicy) {
        const before = decision.assertExecutionCanStart;
        decision.assertExecutionCanStart = () => { target(); before?.(); };
      }
      return decision;
    }) satisfies NonNullable<Parameters<typeof createPiSession>[0]["canUseTool"]>,
  };
  const session = await (resumeSessionFile ? resumePiSession(options) : createPiSession(options));
  const shellOwner = session.sessionManager.getSessionId();
  const abort = () => {
    backgroundShellRegistry.stopBySession(shellOwner);
    void session.abort().catch(error => console.warn("[schedule]", maskSecrets((error as Error).message)));
  };
  signal.addEventListener("abort", abort, { once: true });
  try {
    target();
    const previous = session.sessionManager.getLeafId();
    run.started();
    await session.prompt(scheduledInstruction(task, run));
    await backgroundShellRegistry.waitForSession(shellOwner);
    signal.throwIfAborted();
    return { ...scheduledReply(session, previous), important, sessionFile: session.sessionManager.getSessionFile() };
  } catch (error) {
    signal.throwIfAborted();
    return { text: maskSecrets((error as Error).message), failed: true, sessionFile: session.sessionManager.getSessionFile() };
  } finally {
    signal.removeEventListener("abort", abort);
    backgroundShellRegistry.stopBySession(shellOwner);
    await Promise.all([disposePiSession(session), revokeWindowsExecutionOwners([owner, shellOwner])]);
  }
}
