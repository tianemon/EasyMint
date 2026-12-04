import {existsSync,renameSync} from "node:fs";
import path from "node:path";
import {z} from "zod";
import {DEFAULT_MINTBOT_THINKING,type MintBotProfile} from "../../shared/mintbot";
import {resolveThinkingLevel,type ThinkingLevelValue} from "../../shared/thinking-levels";
import type {ResearchInbox} from "./mintbot-inbox";
import type {BotHost} from "./mintbot-lifecycle";
import {acceptMintBotCut,compactionTailTokens,foregroundCompaction,installMintBotRequestPolicy,mintBotCompaction} from "./mintbot-compaction";
import {limitDeliveryProjection} from "./mintbot-delivery-context";
import type {MintBotNotice} from "./mintbot-handoff";
import {prepareMintBotEventHistory, projectMintBotEventMessages} from "./mintbot-event-journal";
import { resolveMintBotModel } from "./mintbot-model";
import type { MintBotWorkerSettings } from "../../shared/mintbot";
import {getModelRuntime} from "./pi-init";
import {supportedThinkingLevelsOfSpec} from "./pi-init-static";
import {disposePiSession} from "./pi-session";
import {createAgentSession,getDefaultResourceLoaderClass,getSessionManagerClass,getSettingsManagerClass,getPiTokenEstimator,type ToolDefinition} from "./pi-sdk";
import type {Store} from "./store";

interface SessionOptions {
  systemPrompt: string;
  file: string;
  customTools: ToolDefinition[];
  workerSettings?: MintBotWorkerSettings;
  fork?: {parent:string;runId:string};
  inbox?: ResearchInbox;
  memoryReference?: () => Promise<{ customType: string; content: string; display: boolean; details?: unknown } | undefined>;
  canUseMemory?: () => boolean;
  foregroundPolicy?: {signal:AbortSignal;maintenance?:boolean;cutoff?:number;reportSequence?:number|null;eventId?:string};
}

export function researchJournal(directory:string,runId:string) {
  return path.join(directory,`research-${z.uuid().parse(runId)}.jsonl`);
}

/** Session assembly owns the Pi model, SDK extensions and context policy for a single Bot generation. */
export function botSessionFactory(
  host: Pick<BotHost, "base" | "generation" | "active" | "cycle">,
  store: Store,
  directory: string,
  sessionFile: string,
  profile: () => MintBotProfile,
  canCompactNow: () => boolean,
  publishedNotices: () => readonly MintBotNotice[] = () => [],
) {
  const generation=host.generation;
  return async function openAgent({systemPrompt,file,customTools,fork,inbox,memoryReference,canUseMemory,foregroundPolicy,workerSettings}:SessionOptions) {
    const cycle = host.cycle();
    const checkForeground = () => {
      if (!host.active() || host.cycle() !== cycle || foregroundPolicy?.maintenance && !canCompactNow()) {
        throw new Error("MintBot 的会话写入资格已变化。");
      }
    };
    const foreground = file === sessionFile;
    const preferences = foreground ? profile() : undefined;
    const [modelRuntime, model, SessionManager, ResourceLoader, SettingsManager] = await Promise.all([
      getModelRuntime(store), resolveMintBotModel(store, foreground ? preferences?.model : workerSettings?.model),
      getSessionManagerClass(), getDefaultResourceLoaderClass(), getSettingsManagerClass(),
    ]);
    if (!model) throw new Error("请先在 EasyMint 设置中选择可用模型。");
    const resuming = existsSync(file);
    let sessionManager = resuming ? SessionManager.open(file, directory, host.base) : SessionManager.create(host.base, directory);
    if (!resuming) sessionManager.setSessionFile(file);
    const notices = foreground && foregroundPolicy ? publishedNotices() : [];
    const published = new Map(notices.map(notice => [notice.id, notice]));
    const cutoff = foregroundPolicy?.cutoff ?? Number.MAX_SAFE_INTEGER;
    type ContextMessages = ReturnType<typeof sessionManager.buildSessionProjection>["messages"];
    const currentMemory = (messages: ContextMessages) => {
      const useRecentMemory = !foregroundPolicy?.eventId && !foregroundPolicy?.maintenance && memoryReference && canUseMemory?.();
      const currentUser = useRecentMemory ? messages.map(message => message.role).lastIndexOf("user") : -1;
      return messages.filter((message,index) => message.role !== "custom" ||
        message.customType !== "easymint_memory" || (currentUser >= 0 && index > currentUser));
    };
    const projectHistory = (messages: ContextMessages) => {
      const selected = foregroundPolicy?.reportSequence ?? null;
      const visible = projectMintBotEventMessages(limitDeliveryProjection(messages,generation,cutoff,selected,published),
        generation,cutoff,published,foregroundPolicy?.eventId,selected);
      return currentMemory(visible);
    };
    if (foreground && foregroundPolicy) {
      foregroundPolicy.signal.throwIfAborted();
      checkForeground();
      prepareMintBotEventHistory(sessionManager, generation, notices, cutoff);
    }
    const estimator = foreground && model.contextWindow > 0 ? await getPiTokenEstimator() : undefined;
    const compaction = foreground ? foregroundCompaction(model.contextWindow || 0, model.maxTokens)
      : { enabled: true, reserveTokens: 4096 };
    // Always pass the resolved level, including off, even for resumed conversations.
    const levels = supportedThinkingLevelsOfSpec(model);
    let thinking: ThinkingLevelValue | undefined;
    if (foreground) thinking = resolveThinkingLevel(preferences?.chatThinking ?? DEFAULT_MINTBOT_THINKING, levels) as ThinkingLevelValue;
    else thinking = resolveThinkingLevel(workerSettings?.thinking ?? store.getSettings().chatThinkingLevel ?? "medium", levels) as ThinkingLevelValue;
    const settingsManager = SettingsManager.inMemory({ compaction });
    if (estimator && foregroundPolicy?.maintenance) {
      settingsManager.getCompactionKeepRecentTokens = () => mintBotCompaction(model.contextWindow, model.maxTokens,
        compactionTailTokens(sessionManager.getBranch(), sessionManager.buildSessionProjection(), estimator)).keepRecentTokens;
    }
    const agentDir = path.join(directory, "resources");
    const resourceLoader = new ResourceLoader({
      cwd: host.base, agentDir, settingsManager,
      noExtensions: true, noSkills: true, noContextFiles: true, noPromptTemplates: true, noThemes: true,
      disabledBuiltinExtensions: ["mcp"], appendSystemPrompt: [], systemPrompt,
      extensionFactories: [
        ...(foreground && foregroundPolicy ? [{name:"mintbot-context",factory:(pi:import("@earendil-works/pi-coding-agent").ExtensionAPI)=>{
          // Known windows use the final budget policy after all context extensions.
          if (!estimator) pi.on("context", event => ({messages:projectHistory(event.messages)}));
          pi.on("session_before_compact",event=>{
            if (!estimator || !foregroundPolicy.maintenance || foregroundPolicy.signal.aborted || !canCompactNow() ||
                !acceptMintBotCut(event, sessionManager.buildSessionProjection())) return {cancel:true};
            const prep = event.preparation;
            prep.messagesToSummarize = projectHistory(prep.messagesToSummarize);
            prep.turnPrefixMessages = projectHistory(prep.turnPrefixMessages);
          });
        }}] : []),
        ...(inbox ? [{ name: "mintbot-handoff", factory: inbox.extension }] : []),
        ...(memoryReference ? [{ name: "mintbot-memory", factory: (pi: import("@earendil-works/pi-coding-agent").ExtensionAPI) => {
          if (!foreground || !foregroundPolicy) pi.on("context", event => ({messages:currentMemory(event.messages)}));
          pi.on("before_agent_start", async event => {
            if (event.messageType !== "user") return;
            const message = await memoryReference();
            if (message) return { message };
          });
        } }] : []),
      ],
    });
    await resourceLoader.reload();
    if (fork && !existsSync(file)) {
      const branch = SessionManager.forkFrom(researchJournal(directory,fork.parent), host.base, directory, { id: fork.runId });
      branch.appendCustomEntry("mintbot-run", fork.runId);
      renameSync(branch.getSessionFile()!, file);
      sessionManager = SessionManager.open(file, directory, host.base);
    }
    const { session } = await createAgentSession({
      cwd: host.base, agentDir, model, modelRuntime, settingsManager, sessionManager, resourceLoader,
      ...(thinking ? { thinkingLevel: thinking } : {}),
      customTools, tools: customTools.map(tool => tool.name),
    });
    if (inbox || memoryReference || foregroundPolicy) {
      try {
        await session.bindExtensions({ mode: "rpc" });
        if (foreground && foregroundPolicy && estimator) {
          foregroundPolicy.signal.throwIfAborted();
          checkForeground();
          const { signal, maintenance } = foregroundPolicy;
          await installMintBotRequestPolicy(session, estimator, { signal, maintenance, check: checkForeground, projection: projectHistory });
        }
      }
      catch (error) { await disposePiSession(session); throw error; }
    }
    return session;
  };
}
