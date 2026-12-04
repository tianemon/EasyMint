import type { MintBotModelRef, MintBotWorkerSettings } from "../../shared/mintbot";
import { isSafeSessionId } from "../../shared/session-id";
import type { AgentService } from "./agent-service";
import { getActiveModel, getModelRuntime } from "./pi-init";
import { readCache } from "./session-cache";
import type { Store } from "./store";

/** Capture the launching development chat, independently of the worker's target project. */
export function sourceWorkerSettings(sessionId: string | undefined, agents: AgentService, store: Store): MintBotWorkerSettings {
  const settings = store.getSettings();
  if (!sessionId || !isSafeSessionId(sessionId)) return { thinking: settings.chatThinkingLevel ?? "medium" };
  const chat = agents.findActiveChat(sessionId);
  const cache = chat?.session?.model && chat.session.thinkingLevel ? undefined : readCache(sessionId);
  const bound = chat?.session?.model;
  const provider = bound?.provider ?? (chat?.currentModel ? chat.provider : undefined) ?? settings.apiProviders?.current;
  const id = bound?.id ?? chat?.currentModel ?? cache?.model;
  return { model: provider && id ? { provider, id } : undefined,
    thinking: chat?.session?.thinkingLevel ?? chat?.thinkingLevel ?? cache?.thinkingLevel ?? settings.chatThinkingLevel ?? "medium" };
}

export async function resolveMintBotModel(store: Store, selected?: MintBotModelRef) {
  if (!selected) return getActiveModel(store);
  const runtime = await getModelRuntime(store);
  const models = await runtime.getAvailable(selected.provider);
  const model = models.find(candidate => candidate.provider === selected.provider && candidate.id === selected.id);
  if (!model) throw new Error(`模型不可用：${selected.provider}/${selected.id}，请检查供应商配置`);
  return model;
}
