import { expect, it } from "vitest";
import { ResultCollector } from "./collector";
import type { AgentSessionEvent } from "../pi-sdk";

it("joins all id-less tool-loop assistant messages exactly once", () => {
  const c = new ResultCollector();
  const send = (e: unknown) => c.onEvent(e as AgentSessionEvent);
  const assistant = (text: string) => ({ role: "assistant", content: [{ type: "text", text }] });
  send({ type: "message_update", message: assistant("first...") });
  send({ type: "message_end", message: assistant("first final") });
  send({ type: "message_update", message: assistant("second...") });
  send({ type: "message_end", message: assistant("second final") });
  expect(c.getText()).toBe("first final\n\nsecond final");
  send({ type: "agent_end", messages: [assistant("first final"), { role: "toolResult" }, assistant("second final")] });
  expect(c.getText()).toBe("first final\n\nsecond final");
});

it("keeps each low-level run once when one SDK prompt retries or accepts queued input", () => {
  const c = new ResultCollector();
  const send = (e: unknown) => c.onEvent(e as AgentSessionEvent);
  const assistant = (text: string) => ({role:"assistant",content:[{type:"text",text}]});
  for (const run of [["先查", "返回了一半"], ["继续", "最终结果"]]) {
    send({type:"agent_start"});
    for (const line of run) {
      send({type:"message_update",message:assistant(line.slice(0,1))});
      send({type:"message_end",message:assistant(line)});
    }
    send({type:"agent_end",messages:run.map(assistant)});
  }
  expect(c.getText()).toBe("先查\n\n返回了一半\n\n继续\n\n最终结果");
});
