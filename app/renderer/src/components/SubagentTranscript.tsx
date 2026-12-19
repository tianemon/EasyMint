import { ChevronRight } from "lucide-react";
import { UserBubble } from "./UserBubble";
import { BubbleActions, MessageUsage, useBubbleActions } from "./ChatBubbleActions";
import { useViewerStore } from "../stores/viewer-store";
import { getMsgCopyText } from "./chat-utils";
import type { StreamEntry } from "./StreamPanel";
import {TextBlockView} from "./ChatBlocks";
import { useMemo } from "react";
import { uiText, useUiLocale } from "../lib/i18n";
import { AssistantContent } from "./AssistantContent";
import { CompletedExecution } from "./CompletedExecution";
import { ExecutionProcess } from "./ExecutionProcess";
import { ExecutionTimer } from "./ExecutionTimer";
import { RunningAssistantContent } from "./RunningAssistantContent";
import { StatusBar } from "./StatusBar";
import { UserMessageText } from "./UserMessageText";
import { buildFinalAnswerEntries, buildTurnPresentations, buildTurnTimings, executionLabel, type TurnPresentation } from "./chat-turn-presentation";
import { buildRunningProcessSlices, liveProcessSlice } from "./chat-running-process";
import { buildProcessRecords } from "./execution-process-model";
import { toolActivity, toolArguments } from "./tool-activity";
import type { ChatMessage } from "./chat-utils";
import type { SubagentActivity } from "./subagent-transcript";

/** A stopped child without an authoritative final answer retains its interleaved transcript. */
function childTurns(messages: ChatMessage[], running: boolean): Map<number, TurnPresentation> {
  const turns = buildTurnPresentations(messages, running);
  const lastIndex = messages.reduce((last, m, i) => m.role === "ai" ? i : last, -1);
  if (!running && lastIndex >= 0 && !turns.has(lastIndex)) {
    const last = messages[lastIndex]!;
    // Use the shared execution boundaries, but do not promote an unknown/failed tool step to a final answer.
    if (last.stopReason !== "stop" || last.turnOutcome === "failed") {
      const pending = messages.map((m, i) => i === lastIndex ? { ...m, stopReason: undefined, turnOutcome: undefined } : m);
      const unfinished = buildTurnPresentations(pending, true).get(lastIndex);
      if (unfinished) {
        const preserved = { ...unfinished, active: false, preserveSegments: true,
          interrupted: last.turnOutcome === "cancelled" || last.stopReason === "aborted" };
        for (const index of unfinished.indices) turns.set(index, preserved);
      }
    }
  }
  return turns;
}

function systemMessage(message: ChatMessage): JSX.Element {
  return <details className="execution-system-message group/notice"><summary className="flex cursor-pointer items-center gap-1 list-none [&::-webkit-details-marker]:hidden">
    <ChevronRight size={13} className="group-open/notice:rotate-90" aria-hidden="true" />{uiText("ui.ToolActivity.notice")}</summary>
    <UserMessageText text={message.text ?? ""} /></details>;
}

function ChildPrompt({ message, sessionId }: { message: ChatMessage; sessionId: string }) {
  const { visible, events } = useBubbleActions();
  return <div className="user-message-shell relative shrink-0 min-w-0" {...events}>
    <UserBubble msg={message} actions={{text:getMsgCopyText(message),sid:sessionId,visible}}
      onViewImage={src => useViewerStore.getState().openImage(src, undefined, {fitToWindow:true})} />
  </div>;
}

function ChildReply({message, sessionId, entries, conclusions, inputs}: {
  message: ChatMessage; sessionId: string; entries: StreamEntry[]; conclusions: StreamEntry[];
  inputs: Map<string, Record<string, unknown>>;
}) {
  const { visible, events } = useBubbleActions();
  const hasAnswer = conclusions.length > 0;
  return <div className={hasAnswer && message.usage ? "msg-with-output-meta" : undefined}>
    <div className="msg-agent-row"><div className="msg-agent-content min-w-0 relative">
      <AssistantContent entries={entries} conclusions={conclusions} messageId={String(message.id)}
        toolInputs={inputs} streaming={false} readOnlyQuestions actionEvents={events}
        actions={hasAnswer && <BubbleActions text={getMsgCopyText({...message,entries:conclusions})}
          sid={sessionId} visible={visible} timestamp={message.completedAt}
          metadata={message.usage && <MessageUsage usage={message.usage} />} />} />
    </div></div>
  </div>;
}

export function SubagentTranscript({ messages, running, sessionId, title, activity }: {
  messages: ChatMessage[]; running: boolean; sessionId: string; title: string; activity: SubagentActivity;
}): JSX.Element {
  const locale = useUiLocale();
  const turns = useMemo(() => childTurns(messages, running), [messages, running]);
  const final = useMemo(() => buildFinalAnswerEntries(messages, running), [messages, running]);
  const timings = useMemo(() => buildTurnTimings(messages, running), [messages, running]);
  const rows = useMemo(() => buildRunningProcessSlices(messages, turns, false, true), [messages, turns]);
  const currentTool = activity.tools.at(-1);
  const live = liveProcessSlice(rows, currentTool?.id);
  const fallback = live && buildProcessRecords(live.chunks ?? [], true).filter(record => record.state === "running").at(-1);
  const current = currentTool ? toolActivity(currentTool.name, currentTool.args)
    : activity.kind === "thinking" ? { text: uiText("ui.ChatPanel.thinking"), icon: "thinking" }
      : activity.kind === "text" ? { text: uiText("ui.ChatPanel.processing") }
        : fallback ? { text: fallback.text, fullText: fallback.fullText, icon: fallback.icon } : { text: uiText("ui.ChatPanel.processing") };
  const status = { ...current, busy: running };
  return <>
    {messages.map((message, index) => {
      const turn = turns.get(index);
      if (message.role === "user") {
        if (turn && !turn.active && !turn.preserveSegments) return null;
        return <div key={message.keyId ?? message.id} className={message.customType ? "subagent-ai-content" : "flex justify-end"}>
          {message.customType ? systemMessage(message) : <ChildPrompt message={message} sessionId={sessionId}/>}
        </div>;
      }
      const timing = timings.get(index);
      const header = (turn?.first ?? timing?.first) === index;
      const grouped = !!(turn?.active || turn?.preserveSegments);
      const entries = turn && !grouped ? turn.finalEntries.get(index) ?? [] : message.entries ?? [];
      if (!header && (grouped ? !(rows.get(index) ?? []).some(slice => !slice.key || slice.key !== live?.key) : !entries.length)) return null;
      const inputs = new Map((message.entries ?? []).flatMap(e => e.kind === "tool_use" && e.id ? [[e.id, toolArguments(e.input)] as const] : []));
      return <div key={message.keyId ?? message.id} data-subagent-message={message.id} className="subagent-flow-row">
        {header && <span className="font-medium break-words">{title}</span>}
        <div className="subagent-ai-content">
          {header && timing?.active && <div className="execution-time-heading"><ExecutionTimer startedAt={timing.startedAt} /></div>}
          {header && turn?.preserveSegments && !turn.active && <div className="execution-time-heading">{(turn.durationMs ?? timing?.durationMs) === undefined ? uiText("ui.ChatPanel.elapsedUnknown") : executionLabel(turn.durationMs ?? timing?.durationMs, locale.startsWith("en"), true)}</div>}
          {header && !timing?.active && !grouped && <CompletedExecution id={`${sessionId}:${turn?.key ?? `plain:${message.id}`}`} sessionId={sessionId}
            durationMs={turn?.durationMs ?? timing?.durationMs} messages={messages} turn={turn} renderSystemMessage={systemMessage} readOnlyQuestions />}
          {grouped ? <RunningAssistantContent slices={rows.get(index) ?? []} omitProcessKey={live?.key} sessionId={sessionId}
            messageId={String(message.id)} toolInputs={inputs} streaming={running && !!message.streaming} active={!!turn?.active} interrupted={turn?.interrupted} readOnlyQuestions />
            : entries.length > 0 && <ChildReply message={message} sessionId={sessionId} entries={entries} conclusions={final.get(index) ?? []} inputs={inputs} />}
        </div>
      </div>;
    })}
    {running && <div className="subagent-ai-content">
      {live ? <ExecutionProcess id={`${sessionId}:${live.key}`} chunks={live.chunks!} active liveStatus={status} />
        : <StatusBar sessionId={sessionId} presentation={status} showCompletedOutcome={false} />}
    </div>}
  </>;
}

/** Host-backed worker history may contain only public user/assistant text, not SDK execution events. */
export function SubagentChatLog({messages}:{messages:readonly {role:"user"|"assistant";text:string}[]}){
  return <>{messages.map((message,i)=>message.role==="user"?
    <div key={i} className="flex justify-end"><SubagentUserBubble text={message.text}/></div>:
    <div key={i} className="subagent-ai-content"><TextBlockView block={{kind:"text",text:message.text}}/></div>)}</>;
}


function SubagentUserBubble({text}:{text:string}){
  return <div className="msg-bubble-user rounded-[var(--radius-lg)] px-[14px] py-1.5 leading-[1.55] max-w-[80%]"><UserMessageText text={text}/></div>;
}
