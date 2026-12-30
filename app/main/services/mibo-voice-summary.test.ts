import { expect,it,vi } from "vitest";
import { createModels } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { summarizeVoiceCall, voicePreview } from "./mibo-voice-summary";
const model=fauxProvider({provider:"mibo-summary-fixture",models:[{id:"test"}]}).getModel()!;
it("summarizes with the configured provider without tools or a Pi turn",async()=>{
  const completeSimple=vi.fn(async()=>fauxAssistantMessage("双方确定周四交付。"));
  const signal=new AbortController().signal;
  expect(await summarizeVoiceCall({completeSimple},model,[
    {id:"b",role:"assistant",start:200,end:300,text:"好的，周四交付。"},
    {id:"a",role:"user",start:10,end:100,text:"改到周四。"},
  ],signal)).toBe("双方确定周四交付。");
  expect(completeSimple).toHaveBeenCalledWith(model,
    expect.objectContaining({messages:[expect.objectContaining({content:[{role:"user",text:"改到周四。"},{role:"assistant",text:"好的，周四交付。"}].map(row=>JSON.stringify(row)).join("\n")})]}),
    {signal});
  expect(completeSimple.mock.calls).toHaveLength(1);
});


it.each([["青岚","青岚"],["  ","MiBo"]])("carries the configured speaker %j through the installed Pi provider without rewriting a product name or launching a chat",async(name,expected)=>{
  const faux=fauxProvider({provider:"voice-caption",models:[{id:"caption"}]});
  const runtime=createModels();runtime.setProvider(faux.provider);
  const note="讨论了 Live API，导出文件待核实。";
  faux.setResponses([context=>{
    expect(context.messages[0].content).toContain(`昵称为 ${JSON.stringify(expected)}`);
    expect(context.messages[0].content).toContain("100 个字符");
    expect(context.messages[0].content).toContain("第二人称");
    expect(context.messages[0].content).toContain("不把模型、服务商或语音渠道当作发言者");
    expect(context.messages.map(m=>m.role)).toEqual(["system","user"]);
    expect(context.messages[1]).toMatchObject({role:"user",content:[{role:"user",text:"Live API 的导出做好了吗？"},{role:"assistant",text:"我可以试试。"}].map(row=>JSON.stringify(row)).join("\n")});
    expect(context.messages[0]).not.toHaveProperty("toolsAdded");
    return fauxAssistantMessage(note);
  }]);
  expect(await summarizeVoiceCall(runtime,faux.getModel(),[
    {id:"u",role:"user",text:"Live API 的导出做好了吗？",start:1,end:2},
    {id:"a",role:"assistant",text:"我可以试试。",start:3,end:4},
  ],new AbortController().signal,{name})).toBe(note);
  expect(faux.state.callCount).toBe(1);
});

it("an interrupted call summarizes only saved speech; timeout or provider failure cannot blank its durable excerpt",async()=>{
  const {mkdtempSync,rmSync}=await import("node:fs"),{tmpdir}=await import("node:os"),{join}=await import("node:path");
  const {randomUUID}=await import("node:crypto"),{voiceHistory}=await import("./mintbot-voice-history");
  const temporary=mkdtempSync(join(tmpdir(),"mibo-voice-recap-"));
  try{
    const id=randomUUID(),store=voiceHistory(temporary,"fixture");
    const fragment={id:"raw",role:"user" as const,text:"定在周四",start:10,end:100};
    expect(store.append({id,generation:"fixture",completed:false,fragments:[fragment]})).toBe(false);
    const endedAt=Date.now()+3000;
    const clock=vi.spyOn(Date,"now").mockReturnValue(endedAt);
    try{expect(store.append({id,generation:"fixture",completed:true,complete:false,fragments:[]})).toBe(true);}
    finally{clock.mockRestore();}
    const fallback=()=>voiceHistory(temporary,"fixture").calls()[0];
    const expectExcerpt=()=>expect(fallback()).toMatchObject({completed:true,complete:false,generated:false,summary:"定在周四",count:1,endedAt});
    const controller=new AbortController();
    const hung=summarizeVoiceCall({completeSimple:()=>new Promise(()=>{})},model,[fragment],controller.signal,{complete:false});
    controller.abort();
    await expect(hung).rejects.toThrow();expectExcerpt();
    const denied=vi.fn(async()=>{throw new Error("fixture provider unavailable");});
    await expect(summarizeVoiceCall({completeSimple:denied},model,[fragment],new AbortController().signal,{complete:false})).rejects.toThrow("unavailable");
    expectExcerpt();
    const completeSimple=vi.fn(async()=>fauxAssistantMessage("讨论了周四的安排。"));
    const summary=await summarizeVoiceCall({completeSimple},model,[fragment],new AbortController().signal,{complete:false});
    expect(completeSimple).toHaveBeenCalledWith(model,expect.objectContaining({systemPrompt:expect.stringContaining("只概括已记录的片段")}),expect.anything());
    expect(store.completeSummary(id,summary!)).toBe(true);
    expect(fallback()).toMatchObject({id,generated:true,complete:false,summary,count:1,endedAt});
    expect(store.call(id)?.fragments).toEqual([fragment]);
    expect(store.rows(Infinity).map(row=>row.text)).toEqual(["定在周四"]);
    expect(store.append({id,generation:"fixture",completed:true,complete:false,fragments:[]})).toBe(false);
  }finally{rmSync(temporary,{recursive:true,force:true});}
});

it("keeps a connected silent call and excludes close-drain time from its duration",async()=>{
  const {mkdtempSync,rmSync}=await import("node:fs"),{tmpdir}=await import("node:os"),{join}=await import("node:path");
  const {randomUUID}=await import("node:crypto"),{voiceHistory}=await import("./mintbot-voice-history");
  const temporary=mkdtempSync(join(tmpdir(),"mibo-voice-ended-"));
  const time=vi.spyOn(Date,"now");
  try{
    const id=randomUUID(),generation="fixture",store=voiceHistory(temporary,generation);
    const opening=Date.parse("2026-12-09T10:00:00Z"),started=opening+1000,stopped=started+63_000;
    const base={id,generation,fragments:[]};
    time.mockReturnValue(opening);
    expect(store.append({...base,completed:false})).toBe(false);
    time.mockReturnValue(started);
    expect(store.append({...base,completed:false,mediaStarted:started})).toBe(false);
    expect(store.calls()).toEqual([]);
    time.mockReturnValue(stopped+2500);
    expect(store.append({...base,completed:true,mediaEnded:stopped,complete:true})).toBe(false); // no text to summarize
    expect(voiceHistory(temporary,generation).calls()).toMatchObject([{id,started,endedAt:stopped,completed:true,summary:"",count:0}]);
  }finally{time.mockRestore();rmSync(temporary,{recursive:true,force:true});}
});

it("keeps the full transcript but stops the card at a complete sentence",async()=>{
  const text="头"+"原话".repeat(8000)+"中间决定"+"后续".repeat(8000)+"尾";
  const brief="你和 MiBo 聊了交付安排，定在周四。";
  const output=brief+"详细过程".repeat(1000)+"最后的决定";
  const completeSimple=vi.fn(async()=>fauxAssistantMessage(output));
  expect(await summarizeVoiceCall({completeSimple},model,[{id:"long",role:"user",start:0,end:100,text}],new AbortController().signal)).toBe(brief);
  expect(completeSimple).toHaveBeenCalledWith(model,expect.objectContaining({messages:[expect.objectContaining({content:JSON.stringify({role:"user",text})})]}),expect.anything());
});

it("counts visible characters, including the ellipsis, without breaking emoji",()=>{
  const full="字".repeat(98)+"👩‍💻好";
  expect(voicePreview(full)).toBe(full);
  expect(voicePreview(full+"呀")).toBe("字".repeat(98)+"👩‍💻…");
  expect(voicePreview("  你和青岚聊了周末计划。\n决定去爬山。 ")).toBe("你和青岚聊了周末计划。 决定去爬山。");
});
