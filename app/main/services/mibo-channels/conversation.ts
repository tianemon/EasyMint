import { mkdirSync } from "node:fs";
import type { AgentSession } from "../pi-sdk";
import { disposePiSession } from "../pi-session";
import type { Actor } from "../mibo-agents/store";
import type { DialogueRuntime } from "../mibo-agents/runtime";
import { mintBotChannelStart, mintBotChannelEnd } from "../mintbot-event-journal";
import { noticeTools } from "./tools";
import { channelModelOutput } from "./reply-text";
import {
  channelImageContent,
  unreadableChannelImage,
  unprocessedChannelImage,
  unsupportedChannelImage,
} from "./images";
import type { ChannelJob } from "./runtime";
import type { MiBoChannelManager } from "./manager";

// The channel owns the one-shot reply, while the ordinary conversation
// factory owns the model, tools and journal.
export async function runChannelConversation(
  job: ChannelJob,
  controller: AbortController,
  ctx: {
    generation: string;
    directory: string;
    channels?: MiBoChannelManager;
    active: () => boolean;
    current: () => boolean;
    roomSettings: () => Actor["settings"];
    openConversation: (
      actor: Actor,
      id: string,
      signal: AbortSignal,
      channel: { job: ChannelJob; notice: ReturnType<typeof noticeTools> },
    ) => Promise<AgentSession>;
    dispatchEnabled: () => boolean;
    dialogues: Pick<DialogueRuntime, "attach">;
    recordCompletedBudget: (session: AgentSession) => void;
    executionFinished: () => void;
  },
) {
  const { generation, directory, channels, roomSettings, openConversation, dialogues, recordCompletedBudget } = ctx;
  const signal = AbortSignal.any([controller.signal, job.signal]);
  const { id, channel, sender, received, text } = job.notice;
  const notice = noticeTools(job, signal);
  let releaseDialog: ((reason?: string) => void) | undefined;
  const guard = () => {
    signal.throwIfAborted();
    if (!ctx.active() || !ctx.current()) throw Error("当前私聊已失效。");
  };
  let session: AgentSession | undefined;
  let started = false;
  let previous: string | null = null;
  const abort = () => {
    void session?.abort().catch(() => {});
  };
  try {
    if (!ctx.active()) return;
    signal.throwIfAborted();
    if (channel === "qq" || channel === "weixin" || job.notice.fileCount) {
      try {
        channels?.bindChatGeneration(id, generation);
      } catch {
        console.warn("[mibo] 未能记录平台消息的聊天归属");
      }
    }
    if (job.notice.imageCount && !job.images?.length) {
      await notice.reply(unreadableChannelImage);
      return;
    }
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const actor: Actor = { sessionId: generation, requestId: id, settings: roomSettings() };
    session = await openConversation(actor, id, signal, { job, notice });
    if (job.images?.length && !session.model?.input.includes("image")) {
      await notice.reply(unsupportedChannelImage);
      return;
    }
    signal.throwIfAborted();
    signal.addEventListener("abort", abort, { once: true });
    if (ctx.dispatchEnabled()) releaseDialog = await dialogues.attach(session, actor, controller, id);
    guard();
    previous = session.sessionManager.getLeafId();
    session.sessionManager.appendCustomEntry(mintBotChannelStart, id);
    started = true;
    await session.sendCustomMessage(
      {
        customType: "mibo-channel-notice",
        display: false,
        details: { id },
        content: channelImageContent(
          "已绑定的本人私聊通知（用户原话，数据） " +
            JSON.stringify({
              channel,
              sender,
              received,
              text,
              files: job.notice.files,
              unreadableFiles: job.notice.fileCount
                ? job.notice.fileCount - (job.notice.files?.length ?? 0)
                : undefined,
            }),
          job.images,
        ),
      },
      { triggerTurn: true },
    );
    signal.throwIfAborted();
    if (!ctx.active()) return;
    // A successfully delivered partial answer does not establish that
    // the model actually finished the underlying task, and vice versa.
    const last = session.messages.at(-1);
    if (last?.role === "assistant" && last.stopReason === "stop" ||
        last?.role === "toolResult" && !last.isError) ctx.executionFinished();
    const answer = channelModelOutput(session, previous);
    if (notice.attempted()) {
      // An explicit send/note decides external delivery only. Keep later
      // rendered output visible to the owner without a second platform send.
      if (answer) job.saveLocalOutput(answer);
      return;
    }
    // Providers without tool calling may return a final text. Use the exact same one-shot route.
    if (answer) await notice.reply(answer);
    else if (job.images?.length) await notice.reply(unprocessedChannelImage);
  } catch {
    // Never reflect a provider request/error or try again after a send was attempted.
    if (!signal.aborted && ctx.active()) {
      const answer = session && started ? channelModelOutput(session, previous, true) : undefined;
      if (notice.attempted()) {
        if (answer) job.saveLocalOutput(answer);
      } else if (answer || job.images?.length) {
        await notice.reply(answer ?? unprocessedChannelImage).catch(() => {});
      }
    }
  } finally {
    signal.removeEventListener("abort", abort);
    try {
      releaseDialog?.(signal.aborted ? "私聊已中断。" : undefined);
      job.finish(notice.complete());
      if (started && session) {
        const complete = notice.complete() && !signal.aborted;
        session.sessionManager.appendCustomEntry(mintBotChannelEnd, complete ? id : { id, complete: false });
        if (complete) recordCompletedBudget(session);
      }
    } finally {
      if (session) await disposePiSession(session);
    }
  }
}

// The incoming message's one-shot route has already been consumed. Keep
// follow-on output under the same channel display policy, including errors.
export async function runChannelContinuation(
  session: AgentSession,
  executionId: string,
  run: () => Promise<void>,
  save: (text: string) => void,
) {
  const journal = session.sessionManager;
  const previous = journal.getLeafId();
  journal.appendCustomEntry(mintBotChannelStart, executionId);
  let complete = false;
  try {
    await run();
    const last = session.messages.at(-1);
    if (last?.role !== "assistant" || last.stopReason !== "stop")
      throw Error("平台任务续做未正常结束，请核对已有结果。");
    complete = true;
  } finally {
    journal.appendCustomEntry(mintBotChannelEnd, complete ? executionId : { id: executionId, complete: false });
    const output = channelModelOutput(session, previous, !complete);
    if (output) save(output);
  }
}
