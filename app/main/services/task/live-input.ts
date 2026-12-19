import type { AgentSession, AgentSessionEvent } from "../pi-sdk";
import type { PiChatEvent } from "../event-bridge";
import { subagentPrompt } from "../subagent-attachments";
import type { SubagentUpload } from "../../../shared/subagent-history";
import { inlineImages } from "../../../shared/inline-images";
import { messageText } from "../memory/source";
import { attachmentHistory } from "../mintbot-attachments";

// Only the executor owns the writer. Discovery validates the journal and the
// caller's project before looking up this exact, transient SDK session.
type LiveChild = {
  parentId: string;
  session: AgentSession;
  signal?: AbortSignal;
  stream?: (event: PiChatEvent) => void;
  ending: boolean;
};
const writers = new Map<string, LiveChild>();

/** A read-only projection for the existing queue UI, including after reopening. */
export function childFollowUps(file: string, parentId: string, id: string) {
  const live = writers.get(file);
  if (!live || live.parentId !== parentId || live.session.sessionId !== id || live.ending || live.signal?.aborted) return;
  const prompts = live.session.getFollowUpMessages?.();
  if (!prompts?.length) return;
  return prompts.map((prompt, index) => {
    const { text, attachments } = attachmentHistory(prompt);
    return { id: String(index), text, filenames: attachments ? [attachments] : [], nativeFollowUp: true as const };
  });
}

export function bindChildInput(session: AgentSession, parentId?: string, signal?: AbortSignal, stream?: LiveChild["stream"]) {
  const file = session.sessionFile;
  if (!file || !parentId) return;
  const live: LiveChild = { parentId, session, signal, stream, ending: false };
  writers.set(file, live);
  const onEvent = (event: AgentSessionEvent) => {
    if (event.type === "agent_end") live.ending = true;
    if (event.type === "agent_start") live.ending = false;
    if (!live.stream || event.type !== "message_start" || event.message.role !== "user") return;
    // Render what Pi actually consumed, not the first prompt or its attachments.
    const images = inlineImages(event.message.content);
    const { text, attachedFileNames } = attachmentHistory(messageText(event.message.content), images.length);
    try {
      live.stream({ type: "user_message", sessionId: session.sessionId, timestamp: event.message.timestamp, text, images,
        ...(attachedFileNames && { details: { subagentDocuments: attachedFileNames } }) });
    } catch { /* A closed drawer must not interrupt execution. */ }
  };
  return { onEvent, dispose() { if (writers.get(file) === live) writers.delete(file); } };
}

export async function queueChildInput(file: string, parentId: string, id: string, mode: "steer" | "followUp",
    text: string, files: SubagentUpload[], check: () => void, stream?: LiveChild["stream"]) {
  const live = writers.get(file);
  const unavailable = () => new Error("子智能体当前回合已结束或尚未就绪，请重新发送。");
  if (!live || live.parentId !== parentId || live.session.sessionId !== id) throw unavailable();
  const { session, signal } = live;
  function verify() {
    check();
    if (writers.get(file) !== live || live?.ending || signal?.aborted || !session.isStreaming
        || session.sessionFile !== file || session.sessionId !== id) throw unavailable();
  }
  verify();
  const prompt = await subagentPrompt(text, files, signal ?? new AbortController().signal);
  if (prompt.images?.length && !session.model?.input?.includes("image")) throw new Error("当前子智能体模型不支持图片输入。");
  verify();
  // Pi owns ordering, image normalization and journal writes. Never restart
  // a prompt or replay an input on an already completed worker.
  live.stream = stream ?? live.stream;
  const disposition = await session[mode](prompt.text, prompt.images);
  if (disposition === "queued" && (!session.isStreaming || live.ending) &&
      (mode === "steer" ? session.getSteeringMessages() : session.getFollowUpMessages()).length) throw unavailable();
}
