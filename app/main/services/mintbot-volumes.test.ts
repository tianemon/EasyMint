import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { botDirectory, botSessionFile, botTaskFile } from "./mintbot-generation";
import { MintBotInputs } from "./mintbot-inputs";
import { MintBotHandoff } from "./mintbot-handoff";
import { MintBotTimeline } from "./mintbot-timeline";
import { MintBotVolumes, purgeMintBotVolumes } from "./mintbot-volumes";
import { purgeMintBotHistoryArchive } from "./mintbot-history-archive";

const fixtures:string[]=[];
afterEach(()=>{
  for (const dir of fixtures.splice(0)) rmSync(dir,{recursive:true,force:true});
  vi.restoreAllMocks();
});

function fixture(withChannelWelcome=false) {
  const base=mkdtempSync(path.join(os.tmpdir(),"mibo-volumes-"));
  fixtures.push(base);
  const generation=randomUUID();
  const file=botSessionFile(base,generation);
  const dir=botDirectory(base,generation);
  const inputs=new MintBotInputs(base,generation);
  const ledger=new MintBotHandoff(botTaskFile(base,generation),()=>{});
  const timeline=()=>new MintBotTimeline(file,base,generation,inputs,ledger);
  const start=SessionManager.create(base,base);
  start.setSessionFile(file);
  start.appendThinkingLevelChange("high");
  start.appendModelChange("fixture","local");
  start.appendMessage({role:"system",content:"test system",timestamp:Date.now()});
  const round=(manager:SessionManager,i:number)=>{
    const id=randomUUID();
    inputs.accept({id,text:"question "+i,files:[]});
    inputs.claimNext();
    manager.appendCustomEntry("mintbot-input",id);
    const first=manager.appendMessage({role:"user",content:"question "+i,timestamp:Date.now()});
    const call="call-"+i;
    manager.appendMessage(fauxAssistantMessage(fauxToolCall("lookup",{},{id:call}),{stopReason:"toolUse"}));
    manager.appendMessage({role:"toolResult",toolName:"lookup",toolCallId:call,content:[{type:"text",text:"private-tool-"+i}],isError:false,timestamp:Date.now()});
    const answer=manager.appendMessage(fauxAssistantMessage(withChannelWelcome && i===0
      ? [{type:"text",text:"answer 0"},{type:"text",text:"part two"}] : "answer "+i));
    manager.appendCustomEntry("mintbot-input-end",id);
    inputs.finish(id,"done");
    return {first,answer,id};
  };
  const origin=round(start,0);
  if(withChannelWelcome) inputs.recordChannelWelcome(origin.id,origin.answer,"connection intro");
  const open=()=>SessionManager.open(file,base,base);
  const make=()=>new MintBotVolumes(base,generation,()=>true,stage=>timeline().prepareArchive(stage));
  return {base,generation,dir,file,origin,inputs,open,make,round,timeline};
}

it("rolls 50 successful Pi checkpoints at 15/30/45 and preserves the SDK projection and public timeline after every reopen",async()=>{
  const f=fixture(true);
  const firstRef=(await f.timeline().page()).messages.at(-1)!.ref!;
  const changes:number[]=[];
  let volumes=f.make();
  volumes.adopt(f.open());
  const sessionId=f.open().getSessionId();
  for (let i=1;i<=50;i++) {
    const manager=f.open();
    const {first}=f.round(manager,i);
    manager.appendCompaction("summary "+i, first,1_000,{miboVoiceCoverage:["voice-"+i]});
    const expected=manager.buildSessionProjection();
    if(i%7===0) volumes=f.make();
    volumes.boundary(manager);
    volumes.boundary(manager);
    await volumes.settled();
    const actual=f.open();
    expect(actual.getSessionId()).toBe(sessionId);
    const {messages,model,thinkingLevel}=expected;
    expect(actual.buildSessionProjection()).toMatchObject({messages,model,thinkingLevel});
    expect(actual.buildSessionProjection().messages).toStrictEqual(messages);
    const compact=actual.getBranch().filter(e=>e.type==="compaction");
    if(actual.getBranch().length<manager.getBranch().length) {
      changes.push(i);
      expect(compact).toHaveLength(1);
      expect(compact[0].details).toMatchObject({miboVoiceCoverage:Array.from({length:i},(_,n)=>"voice-"+(n+1))});
      expect(existsSync(path.join(f.dir,"previous.pi"))).toBe(true);
    }
  }
  expect(changes).toEqual([15,30,45]);
  expect(f.open().getBranch().filter(e=>e.type==="compaction")).toHaveLength(6); // carried + five new
  expect(readdirSync(f.dir).filter(file=>file.endsWith(".pi"))).toEqual(["previous.pi"]);
  expect(readFileSync(f.file,"utf8")).not.toContain("answer 0");
  const chat=f.timeline();
  expect(await chat.pinTarget(firstRef)).toBe(true);
  const newest=await chat.page(9);
  const messages=[...newest.messages];
  while(messages.length<102) {
    const older=await chat.pageBefore(messages[0].ref!,9);
    expect(older?.messages.length).toBeGreaterThan(0);
    messages.unshift(...older!.messages);
  }
  expect(messages.map(m=>m.text)).toEqual(Array.from({length:51},(_,n)=>["question "+n,n===0?"answer 0\npart two\n\nconnection intro":"answer "+n]).flat());
  expect(new Set(messages.map(m=>m.ref)).size).toBe(102);
  const tool=await chat.tool(randomUUID(),Date.now()+1000,0,()=>{});
  const result=await tool.execute("read-old",{action:"read",ref:firstRef,around:0},undefined,undefined,{} as never);
  expect(JSON.stringify(result.content)).toContain("answer 0");
  expect(JSON.stringify(result.content)).not.toContain("private-tool-");
  purgeMintBotHistoryArchive(f.base,f.generation);
  purgeMintBotVolumes(f.base,f.generation);
  expect(existsSync(path.join(f.dir,"previous.pi"))).toBe(false);
  expect(existsSync(path.join(f.dir,"history.sqlite"))).toBe(false);
});

it("does not count existing summaries on adoption, or swap when the source changed during staging",async()=>{
  const f=fixture();
  const source=f.open();
  for(let i=0;i<20;i++) source.appendCompaction("legacy "+i,f.origin.first,400);
  const volumes=new MintBotVolumes(f.base,f.generation,()=>true, async stage=>{
    await f.timeline().prepareArchive(stage);
    f.round(f.open(),999);
  });
  volumes.adopt(source);
  for(let i=1;i<=14;i++) source.appendCompaction("next "+i,f.origin.first,400);
  volumes.boundary(source);
  await volumes.settled();
  expect(existsSync(path.join(f.dir,"history.sqlite"))).toBe(false);
  source.appendCompaction("next 15",f.round(source,15).first,400);
  volumes.boundary(source);
  await volumes.settled();
  expect(f.open().getBranch().filter(e=>e.type==="compaction")).toHaveLength(35);
  const db=new DatabaseSync(path.join(f.dir,"history.sqlite"),{readOnly:true});
  try {
    for (const table of ["volumes","staged_volumes","messages","images"])
      expect(db.prepare("SELECT COUNT(*) AS n FROM "+table).get()?.n).toBe(0);
  } finally { db.close(); }
  expect((await f.timeline().page()).messages.map(m=>m.text)).toEqual(["question 0","answer 0","question 15","answer 15","question 999","answer 999"]);
  // Simulate a crash after the archive transaction but before rename.
  await f.timeline().prepareArchive({originalFile:f.file,volumeId:"orphan",retainedIds:[]});
  const retry=f.make();
  retry.boundary(f.open());
  await retry.settled();
  expect(f.open().getBranch().filter(e=>e.type==="compaction")).toHaveLength(1);
  const recovered=new DatabaseSync(path.join(f.dir,"history.sqlite"),{readOnly:true});
  try {
    expect(recovered.prepare("SELECT COUNT(*) AS n FROM volumes").get()?.n).toBe(1);
    expect(recovered.prepare("SELECT COUNT(*) AS n FROM staged_volumes").get()?.n).toBe(0);
    expect(recovered.prepare("SELECT COUNT(*) AS n FROM messages WHERE volume='orphan'").get()?.n).toBe(0);
  } finally { recovered.close(); }
  expect((await f.timeline().page()).messages.map(m=>m.text)).toEqual(["question 0","answer 0","question 15","answer 15","question 999","answer 999"]);
});

it("retains the live journal byte for byte if archive verification rejects the candidate",async()=>{
  const f=fixture(),source=f.open();
  const warn=vi.spyOn(console,"warn").mockImplementation(()=>{});
  const volumes=new MintBotVolumes(f.base,f.generation,()=>true,async()=>{throw new Error("fixture");});
  volumes.adopt(source);
  for(let i=1;i<=15;i++)source.appendCompaction("summary "+i,f.round(source,i).first,1_000);
  const original=readFileSync(f.file);
  volumes.boundary(source);
  await volumes.settled();
  expect(warn).toHaveBeenCalledOnce();
  expect(readFileSync(f.file)).toEqual(original);
  expect(existsSync(path.join(f.dir,"next.pi"))).toBe(false);
});
