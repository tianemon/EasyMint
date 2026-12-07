import {existsSync,renameSync} from "node:fs";
import path from "node:path";
import {DEFAULT_MINTBOT_THINKING,type MintBotProfile} from "../../shared/mintbot";
import {resolveThinkingLevel,type ThinkingLevelValue} from "../../shared/thinking-levels";
import type {ResearchInbox} from "./mintbot-inbox";
import type {BotHost} from "./mintbot-lifecycle";
import {botChildSessionFile} from "./mintbot-generation";
import {acceptMintBotCut,compactionTailTokens,foregroundCompaction,installMintBotRequestPolicy,mintBotCompaction,mintBotSummaryInstructions,type MintBotCompactionDraft} from "./mintbot-compaction";
import {limitDeliveryProjection} from "./mintbot-delivery-context";
import type {MintBotNotice} from "./mintbot-handoff";
import {mintBotWakeText, prepareMintBotEventHistory, projectMintBotEventMessages, type MintBotWakeContext} from "./mintbot-event-journal";
import { resolveMintBotModel } from "./mintbot-model";
import type { MintBotWorkerSettings } from "../../shared/mintbot";
import {getModelRuntime} from "./pi-init";
import {supportedThinkingLevelsOfSpec} from "./pi-init-static";
import {disposePiSession} from "./pi-session";
import {createAgentSession,getDefaultResourceLoaderClass,getSessionManagerClass,getSettingsManagerClass,getPiTokenEstimator,type SessionManager,type ToolDefinition} from "./pi-sdk";
import type {Store} from "./store";

interface SessionOptions {
  systemPrompt: string;
  file?: string;
  customTools: ToolDefinition[];
  workerSettings?: MintBotWorkerSettings;
  fork?: {parent:string;runId:string};
  inbox?: ResearchInbox;
  memoryReference?: () => Promise<{ customType: string; content: string; display: boolean; details?: unknown } | undefined>;
  canUseMemory?: () => boolean;
  foregroundPolicy?: {signal:AbortSignal;cutoff?:number;reportSequence?:number|null;eventId?:string;
    followUpContext?: {text:string; required?:boolean}; wake?: MintBotWakeContext};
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
  async function openAgent({systemPrompt,file,customTools,fork,inbox,memoryReference,canUseMemory,foregroundPolicy,workerSettings}:SessionOptions,
    maintenance?: { manager: SessionManager; notices: readonly MintBotNotice[] }) {
    const cycle = host.cycle();
    const checkForeground = () => {
      if (!host.active() || host.cycle() !== cycle || maintenance && !canCompactNow()) {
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
    const resuming = !!file && existsSync(file);
    const journalDir = file ? path.dirname(file) : directory;
    let sessionManager = maintenance?.manager ?? (file
      ? resuming ? SessionManager.open(file, journalDir, host.base) : SessionManager.create(host.base, journalDir)
      : SessionManager.inMemory(host.base));
    if (!maintenance && file && !resuming) sessionManager.setSessionFile(file);
    const notices = maintenance?.notices ?? (foreground && foregroundPolicy ? publishedNotices() : []);
    const published = new Map(notices.map(notice => [notice.id, notice]));
    const cutoff = foregroundPolicy?.cutoff ?? Number.MAX_SAFE_INTEGER;
    type ContextMessages = ReturnType<typeof sessionManager.buildSessionProjection>["messages"];
    const currentMemory = (messages: ContextMessages) => {
      const useRecentMemory = !foregroundPolicy?.eventId && !maintenance && memoryReference && canUseMemory?.();
      const currentUser = useRecentMemory ? messages.map(message => message.role).lastIndexOf("user") : -1;
      return messages.filter((message,index) => message.role !== "custom" ||
        message.customType !== "easymint_memory" || (currentUser >= 0 && index > currentUser));
    };
    const followUpContext = foregroundPolicy?.followUpContext;
    const followUpTimestamp = Date.now();
    const projectHistory = (messages: ContextMessages): ContextMessages => {
      const selected = foregroundPolicy?.reportSequence ?? null;
      const visible = projectMintBotEventMessages(limitDeliveryProjection(messages,generation,cutoff,selected,published),
        generation,cutoff,published,foregroundPolicy?.eventId,selected);
      const history = currentMemory(visible);
      const wake = foregroundPolicy?.wake?.evidence;
      if (wake) {
        for (let index = history.length - 1; index >= 0; index--) {
          const input = history[index];
          if (input?.role === "custom" && mintBotWakeText(input, wake) !== undefined) {
            history[index] = { ...input, content: wake.content };
            break;
          }
        }
      }
      if (!followUpContext) return history;
      const anchor = history.map(message => message.role === "user" || (message.role === "custom" && message.customType === "mintbot-follow-up")).lastIndexOf(true);
      const index = anchor < 0 ? history.length : anchor;
      return [...history.slice(0, index), { role: "custom", display: false, timestamp: followUpTimestamp, content: followUpContext.text,
        customType: followUpContext.required ? "mintbot-follow-up-evidence" : "mintbot-follow-up-context" }, ...history.slice(index)];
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
    if (estimator && maintenance) {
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
            if (!estimator || !maintenance || foregroundPolicy.signal.aborted || !canCompactNow() ||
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
    if (fork && file && !existsSync(file)) {
      const branch = SessionManager.forkFrom(botChildSessionFile(host.base, generation, "research", fork.parent), host.base, journalDir, { id: fork.runId });
      branch.appendCustomEntry("mintbot-run", fork.runId);
      renameSync(branch.getSessionFile()!, file);
      sessionManager = SessionManager.open(file, journalDir, host.base);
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
          await installMintBotRequestPolicy(session, estimator, { signal: foregroundPolicy.signal,
            maintenance: !!maintenance, check: checkForeground, projection: projectHistory });
        }
      }
      catch (error) { await disposePiSession(session); throw error; }
    }
    return session;
  }

  async function openCompaction(signal: AbortSignal): Promise<MintBotCompactionDraft | undefined> {
    const cycle = host.cycle();
    const SessionManager = await getSessionManagerClass();
    const canUseJournal = () => !signal.aborted && host.active() && host.cycle() === cycle && canCompactNow() && existsSync(sessionFile);
    if (!canUseJournal()) return;
    const source = SessionManager.open(sessionFile, directory, host.base);
    const header = source.getHeader();
    const leaf = source.getLeafId();
    if (!header || !leaf) return;
    const manager = SessionManager.inMemory(host.base, undefined, [header, ...source.getBranch()]);
    const notices = publishedNotices();
    const session = await openAgent({ systemPrompt: mintBotSummaryInstructions, file: sessionFile, customTools: [],
      foregroundPolicy: { signal } }, { manager, notices });
    return { session, commit(result) {
      // Check the live branch and append synchronously so only one main-journal writer can proceed.
      if (!canUseJournal()) return;
      const current = SessionManager.open(sessionFile, directory, host.base);
      if (current.getSessionId() !== header.id || current.getLeafId() !== leaf || !current.getEntry(result.firstKeptEntryId)) return;
      prepareMintBotEventHistory(current, generation, notices, Number.MAX_SAFE_INTEGER);
      current.appendCompaction(result.summary, result.firstKeptEntryId, result.tokensBefore, result.details, false, result.usage);
    } };
  }

  return { openAgent, openCompaction };
}
