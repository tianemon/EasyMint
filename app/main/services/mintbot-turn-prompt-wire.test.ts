import type { Model, SystemMessage, UserMessage } from "@earendil-works/pi-ai";
import { stream } from "@earendil-works/pi-ai/api/openai-completions";
import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript";
import { DEEPSEEK_MODELS } from "@earendil-works/pi-ai/providers/deepseek.models";
import { expect, it } from "vitest";

interface Payload {
  messages: Array<{ role: string; content: unknown }>;
  tools: unknown[];
}

async function requestPayload(model: Model<"openai-completions">, messages: Array<SystemMessage | UserMessage>) {
  const captured = new Error("test intercept before HTTP");
  let payload: Payload | undefined;
  const result = await stream(model, normalizeContext({ messages }), {
    apiKey: "offline-fixture",
    onPayload(value) {
      payload = value as Payload;
      throw captured;
    },
  }).result();
  expect(result.stopReason).toBe("error");
  expect(result.errorMessage).toContain(captured.message);
  expect(payload).toBeDefined();
  return payload!;
}

it("Pi serializes MiBo routing in place when supported, and as latest trusted context otherwise", async () => {
  const model = DEEPSEEK_MODELS["deepseek-flash"];
  expect(model.compat?.supportsMidConvoSystemMessages).toBe(true);
  const turn = (value: string, timestamp: number): SystemMessage => ({
    role: "system", content: "", sections: { mibo_turn: `<mibo_turn>\n${value}\n</mibo_turn>` }, timestamp,
  });
  const head: SystemMessage = {
    ...turn("typed-turn", 0),
    sections: { preamble: "stable MiBo profile", ...turn("typed-turn", 0).sections },
    toolsAdded: [{ name: "mibo_todo", description: "Manage todos", parameters: { type: "object", properties: {} } }],
  };
  const user: UserMessage = { role: "user", timestamp: 1, content: "literal user text" };
  const initial = await requestPayload(model, [head, user]);
  const previous = [head, user] as Array<SystemMessage | UserMessage>;
  for (const [index, route] of ["voice-route", "scheduled-route", "task-receipt-route", "follow-up-route"].entries()) {
    const current = [...previous, turn(route, index + 2)];
    const native = await requestPayload(model, current);
    expect(native.messages.slice(0, initial.messages.length)).toEqual(initial.messages);
    expect(native.messages.at(-1)).toMatchObject({ role: "system" });
    expect(JSON.stringify(native.messages.at(-1)?.content)).toContain(route);
    expect(native.tools).toEqual(initial.tools);

    const fallback = await requestPayload({ ...model, compat: { ...model.compat, supportsMidConvoSystemMessages: false } }, current);
    expect(fallback.messages).toHaveLength(initial.messages.length);
    expect(fallback.messages[0]).toMatchObject({ role: "system" });
    const rendered = JSON.stringify(fallback.messages[0]?.content);
    expect(rendered).toContain(route);
    expect(rendered).not.toContain("typed-turn");
    expect(rendered).toContain("stable MiBo profile");
    expect(fallback.tools).toEqual(initial.tools);
    previous.push(current.at(-1)!);
  }

  const cleared: SystemMessage = { role: "system", timestamp: 20, content: "", sections: { mibo_turn: null } };
  const fallback = await requestPayload({ ...model, compat: { ...model.compat, supportsMidConvoSystemMessages: false } },
    [...previous, cleared, { ...user, timestamp: 21 }]);
  expect(JSON.stringify(fallback.messages[0]?.content)).not.toContain("mibo_turn");
  expect(fallback.tools).toEqual(initial.tools);
});

it("keeps original voice content prefix when late fragments and publications come into the next turn",async()=>{
  const {mergeVoiceChronology}=await import("./mintbot-voice-history");
  const {convertToLlm}=await import("@earendil-works/pi-coding-agent");
  const model=DEEPSEEK_MODELS["deepseek-flash"];
  const rows=[{id:"a",callId:"call",role:"assistant" as const,timestamp:4,start:0,end:1,text:"archived",mirrored:false,ingestedAt:5,archivedAfter:5,supplementAt:undefined as number|undefined}];
  const sys:SystemMessage={role:"system",content:"stable",timestamp:0};
  const old:UserMessage={role:"user",content:"before",timestamp:10};
  const next:UserMessage={role:"user",content:"after",timestamp:40};
  const projected=(messages:Parameters<typeof mergeVoiceChronology>[0],voice:Parameters<typeof mergeVoiceChronology>[1])=>
    convertToLlm(mergeVoiceChronology(messages,voice,undefined,true)) as Array<SystemMessage|UserMessage>;
  const first=await requestPayload(model,projected([sys,old],rows));
  const extra=[
    {...rows[0]!,id:"b",timestamp:6,ingestedAt:15,supplementAt:15,text:"late adjacent speech"},
    {...rows[0]!,id:"r",writtenReceipt:true as const,timestamp:16,ingestedAt:undefined,text:"late receipt"},
    {...rows[0]!,id:"mirror",timestamp:17,ingestedAt:17,mirrored:true,text:"do not duplicate"},
  ];
  const assistant={role:"assistant" as const,content:[{type:"text" as const,text:"earlier answer"}],
    timestamp:30,provider:"deepseek",model:"deepseek-flash",api:"openai-completions",stopReason:"stop",usage:{}};
  const prev=await requestPayload(model,projected([sys,old,assistant] as Parameters<typeof mergeVoiceChronology>[0],rows));
  const extended=await requestPayload(model,projected([sys,old,assistant,next] as Parameters<typeof mergeVoiceChronology>[0],[...rows,...extra]));
  expect(prev.messages.slice(0,first.messages.length)).toEqual(first.messages);
  expect(extended.messages.slice(0,prev.messages.length)).toEqual(prev.messages);
  expect(JSON.stringify(extended.messages)).toContain("late adjacent speech");
  expect(JSON.stringify(extended.messages)).toContain("late receipt");
  expect(JSON.stringify(extended.messages)).not.toContain("do not duplicate");
  const toolCall={...assistant,timestamp:44,stopReason:"toolUse",content:[{type:"toolCall",name:"lookup",id:"call_fixture",arguments:{}}]};
  const toolResult={role:"toolResult",timestamp:45,toolCallId:"call_fixture",toolName:"lookup",isError:false,content:[{type:"text",text:"receipt"}]};
  const continued=await requestPayload(model,projected([sys,old,assistant,next,toolCall,toolResult] as Parameters<typeof mergeVoiceChronology>[0],[...rows,...extra]));
  expect(continued.messages.slice(0,extended.messages.length)).toEqual(extended.messages);

});

it("reduces 5,200 short archive fragments on the actual provider payload without dropping or reordering any text",async()=>{
  const {mergeVoiceChronology}=await import("./mintbot-voice-history");
  const {convertToLlm,estimateTokens}=await import("@earendil-works/pi-coding-agent");
  const model=DEEPSEEK_MODELS["deepseek-flash"];
  const segs=Array.from({length:5200},(_,i)=>({
    id:String(i),callId:"synthetic",role:"assistant" as const,timestamp:i*10+100,start:i*10,end:i*10+10,
    text:i.toString(36).padStart(4,"0")+" ",mirrored:false,ingestedAt:60_000,archivedAfter:60_000,
  }));
  const messages:Array<SystemMessage|UserMessage>=[
    {role:"system",timestamp:0,content:"system"},
    {role:"user",timestamp:70000,content:"reply"},
  ];
  const capture=(rows:typeof segs)=>requestPayload(model,convertToLlm(mergeVoiceChronology(messages,rows,undefined,true)) as Array<SystemMessage|UserMessage>);
  // The prior stable branch has the same wire position and per-row encoding but no seal coalescing.
  const before=await capture(segs.map(row=>({...row,archivedAfter:undefined!})));
  const after=await capture(segs);
  const speech=(payload:Payload)=>payload.messages.flatMap((row)=>{
    const flat=typeof row.content==="string"?[row.content]:Array.isArray(row.content)?row.content.map(b=>b.text):[];
    return flat.filter(t=>typeof t==="string"&&t.includes('"kind":"call_transcript_history"')).map(t=>JSON.parse(t).text as string);
  });
  const tokens=(p:Payload)=>p.messages.reduce((sum,row)=>sum+estimateTokens(row as unknown as UserMessage),0);
  expect(speech(before)).toHaveLength(5200);
  expect(speech(after).join("")).toBe(segs.map(s=>s.text).join(""));
  expect(speech(after).length).toBeLessThan(30);
  expect(tokens(after)).toBeLessThan(tokens(before)*0.25);
  console.info("[offline voice fixture]",{beforeRows:before.messages.length,afterRows:after.messages.length,beforeTokens:tokens(before),afterTokens:tokens(after)});
});
