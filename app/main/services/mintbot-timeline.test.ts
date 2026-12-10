import { randomUUID } from "node:crypto";
import {mkdtempSync,readFileSync,writeFileSync,rmSync,realpathSync,statSync,renameSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {DatabaseSync} from "node:sqlite";
import {afterEach,expect,it,vi} from "vitest";
import {MintBotTimeline} from "./mintbot-timeline";
import {MintBotInputs} from "./mintbot-inputs";
import {MintBotHandoff} from "./mintbot-handoff";
import {attachmentPrompt,uploadedAttachment} from "./mintbot-attachments";
import {SessionManager} from "@earendil-works/pi-coding-agent";

vi.mock("./pi-sdk",()=>({getSessionManagerClass:async()=>SessionManager,getDefineToolFn:async()=>(tool:unknown)=>tool}));
const roots:string[]=[];
const generation = randomUUID();
afterEach(()=>{vi.restoreAllMocks();for(const dir of roots.splice(0))rmSync(dir,{recursive:true,force:true});});
const instant=new Date(2026,11,1,10).getTime(),iso=(t:number)=>new Date(t).toISOString();
function fixture(){
  const root=mkdtempSync(path.join(tmpdir(),"bot-history-test-"));roots.push(root);
  const journal=path.join(root,"journal.jsonl"),taskFile=path.join(root,"tasks.json");
  const inputs=new MintBotInputs(root, generation),ledger=new MintBotHandoff(taskFile,()=>{});
  const timeline=new MintBotTimeline(journal,root,generation,inputs,ledger);
  const add=(id:string,text:string,timestamp:number,state="done",names?:string,cutoff?:number)=>{
    inputs.accept({id,text,files:[],cutoff});
    const db=new DatabaseSync(path.join(root,"inputs.sqlite"));
    try{db.prepare("UPDATE inputs SET timestamp=?,state=?,names=? WHERE id=?").run(timestamp,state,names??null,id);}finally{db.close();}
  };
  const writeJournal=(rows:unknown[],version=3)=>writeFileSync(journal,[{type:"session",id:"journal",cwd:root,timestamp:iso(instant-10000),version},...rows].map(x=>JSON.stringify(x)).join("\n")+"\n");
  const published=(n:number)=>writeFileSync(taskFile,JSON.stringify(Array.from({length:n},(_,i)=>({
    id:"task-"+i,runId:"run-"+i,revision:1,kind:"research",title:"task "+i,state:"result",instruction:"test",deliveries:[{
      order:i+1,version:1,key:"end",kind:"final",text:"report "+(i+1),publishedAt:instant-100+i,publishedSeq:i+1}]}))));
  const tool=async(request="now",at=instant,cutoff=999)=>{
    const t=await timeline.tool(request,at,cutoff,()=>{});
    return async (args:Record<string,unknown>)=>{const r=await t.execute("test",args,undefined,undefined,{} as never);return JSON.parse((r.content[0] as {text:string}).text);};
  };
  return {root,inputs,ledger,timeline,tool,add,published,journal,writeJournal};
}
const message=(id:string,parentId:string|null,role:string,text:string,timestamp:number)=>({
  type:"message",id,parentId,timestamp:iso(timestamp),message:{role,content:text,stopReason:"stop",timestamp}});
const marker=(id:string,parentId:string|null,request:string,timestamp:number)=>({type:"custom",customType:"mintbot-input",data:request,id,parentId,timestamp:iso(timestamp)});

it("pages through a search budget without reading the full inputs table and freezes its boundary across later requests",async()=>{
  const f=fixture();
  f.add("seed","needle",instant-1000);
  const db=new DatabaseSync(path.join(f.root,"inputs.sqlite"));
  try{db.exec("BEGIN");const insert=db.prepare("INSERT INTO inputs(id,text,state,timestamp,generation) VALUES(?,?,'done',?,?)");
    for(let i=0;i<510;i++)insert.run("row-"+i,"noise",instant-600+i,generation);db.exec("COMMIT");}finally{db.close();}
  f.add("now","search",instant);
  const windows=vi.spyOn(f.inputs,"historyWindow");
  const ask=await f.tool(), first=await ask({action:"search",query:"needle"});
  expect(first).toMatchObject({matches:[],scanned:500,hasMore:true});
  f.add("late","needle later",instant);
  f.add("second","next page",instant+1);
  const later=await f.tool("second",instant+1);
  const rest=await later({action:"search",query:"needle",cursor:first.nextCursor});
  expect(rest.matches.map((m:{text:string})=>m.text)).toEqual(["needle"]);
  expect(rest.hasMore).toBe(false);
  await expect(later({action:"search",query:"different",cursor:first.nextCursor})).rejects.toThrow("当前可见查询");
  expect(windows).toHaveBeenCalled();expect(windows.mock.calls.every(([limit])=>limit<=501)).toBe(true);
});

it("clips the current input and later same-millisecond messages and marks an unanswered latest turn",async()=>{
  const f=fixture(); f.add("a","old",instant-2);f.add("b","still waiting",instant,"queued");
  f.add("now","ask",instant);f.add("later","should remain hidden",instant);
  f.writeJournal([marker("m",null,"a",instant-2),message("u","m","user","old",instant-2),message("r","u","assistant","older answer",instant),
    marker("lm","r","later",instant),message("lu","lm","user","later SDK copy",instant),message("lr","lu","assistant","other model response",instant)]);
  const ask=await f.tool();
  expect(await ask({action:"latest"})).toMatchObject({messages:[{text:"still waiting"}],answered:false});
  expect((await ask({action:"search",query:"model response"})).matches).toEqual([]);
  expect((await ask({action:"search",query:"old"})).matches).toHaveLength(2);
});

it("pages backwards through the same visible order, including same-time inputs and replies", async () => {
  const f = fixture();
  f.add("b", "first accepted", instant);
  f.add("a", "second accepted", instant);
  f.writeJournal([
    message("q", null, "user", "old question", instant - 1),
    message("r", "q", "assistant", "answer", instant),
  ]);
  const newest = await f.timeline.page(1);
  expect(newest.messages.map(message => message.text)).toEqual(["answer"]);
  expect(newest.hasOlder).toBe(true);
  const beforeReply = await f.timeline.pageBefore(newest.messages[0]!.ref, 1);
  expect(beforeReply).toMatchObject({ messages: [{ text: "second accepted" }], hasOlder: true });
  const older = await f.timeline.pageBefore(beforeReply!.messages[0]!.ref, 2);
  expect(older).toMatchObject({ messages: [{ text: "old question" }, { text: "first accepted" }], hasOlder: false });
  expect(await f.timeline.pageBefore("retired:input/a", 2)).toBeNull();
  expect(await f.timeline.pageBefore(generation + ":input/missing", 2)).toBeNull();
});

it("reads legacy turns without writing their journal; supports local calendar days, adjacent text and raw pagination",async()=>{
  const f=fixture(),before=instant-86400000;
  f.writeJournal([message("old",null,"user","legacy question",before),message("r","old","assistant","answer legacy "+ "长".repeat(6500),before+1)],1);
  const bytes=readFileSync(f.journal);f.add("now","query",instant);const ask=await f.tool();
  const first=await ask({action:"latest"});expect(first.answered).toBe(true);expect(first.messages).toHaveLength(2);
  expect(first.messages[1]).toMatchObject({truncated:true,charOffset:0,nextCharOffset:800});
  const hit=await ask({action:"read",ref:first.messages[1].ref,charOffset:6000});expect(hit.match.text).toHaveLength(514);
  expect(hit.before[0].text).toBe("legacy question");expect(hit.match.truncated).toBe(true);
  expect((await ask({action:"search",day:"2026-11-30",query:"legacy"})).matches).toHaveLength(2);
  await expect(ask({action:"search",day:"2026-11-31"})).rejects.toThrow("有效");
  await expect(ask({action:"read",ref:"other:input/now"})).rejects.toThrow("代次");
  expect(readFileSync(f.journal)).toEqual(bytes);
});

it("uses receipt names and keeps unindexed legacy Pi messages on the active branch",async()=>{
  const f=fixture();f.add("upload","look",instant-3,"done","样本图.png");
  f.writeJournal([marker("m",null,"missing-legacy-id",instant-4),message("u","m","user","old journal only",instant-3),
    message("off","u","assistant","off-branch",instant-2),message("on","u","assistant","valid branch",instant-1)]);
  f.add("now","recent",instant);const ask=await f.tool();
  expect((await ask({action:"search",query:"样本图"})).matches[0]).toMatchObject({source:"input",attachments:"样本图.png"});
  expect((await ask({action:"search",query:"journal only"})).matches[0].ref).toBe(generation + ":pi/journal/u");
  await expect(ask({action:"read",ref:generation + ":pi/journal/off"})).rejects.toThrow("有效分支");
  expect((await ask({action:"read",ref:generation + ":pi/journal/on"})).match.text).toBe("valid branch");
});

it("enumerates more than one delivery page and enforces the original persisted cutoff",async()=>{
  const f=fixture();f.published(14);f.add("now","look up",instant,"done",undefined,11);const ask=await f.tool();
  const one=await ask({action:"deliveries"}),two=await ask({action:"deliveries",cursor:one.nextCursor});
  expect([...one.matches,...two.matches].map(m=>m.sequence)).toEqual([11,10,9,8,7,6,5,4,3,2,1]);
  expect(two.hasMore).toBe(false);expect((await ask({action:"read",ref:two.matches[2].ref})).match.text).toBe("report 1");
  f.inputs.clearHistory();expect(f.inputs.getHistoryInput("now",{at:instant,throughRow:Number.MAX_SAFE_INTEGER})).toBeUndefined();
});

it("reports missing originals and keeps a legacy reference usable after native journal migration",async()=>{
  const f=fixture();
  f.writeJournal([message("u",null,"user","legacy",instant-3),message("answer","u","assistant","old",instant-2)],1);
  f.add("now","search",instant);
  const old=await f.tool(),ref=(await old({action:"search",query:"legacy"})).matches[0].ref;
  SessionManager.open(f.journal,f.root);
  const refreshed=await f.tool();expect((await refreshed({action:"read",ref})).match.text).toBe("legacy");
  const file=realpathSync(f.root)+"/sample.md";
  const receipt=f.inputs.saveFile("now",1,file,"create","body",()=>{
    writeFileSync(file,"body");const stat=statSync(file,{bigint:true});return {identity:stat.dev+":"+stat.ino};
  },()=>false);
  f.add("after","question",instant+1);
  const ask=await f.tool("after",instant+1);
  expect((await ask({action:"read",ref:generation + ":input/now"})).match.files).toEqual([{id:receipt.id,path:file,available:true}]);
  renameSync(file,file+".moved");
  expect((await ask({action:"read",ref:generation + ":input/now"})).match.files[0].available).toBe(false);
});

it("does not reuse a cached tool projection after clear, and uses a conservative legacy cutoff on a clock rollback",async()=>{
  const f=fixture();
  f.add("prior","private",instant-1);f.add("now","request",instant);
  const ask=await f.tool();expect((await ask({action:"latest"})).messages[0].text).toBe("private");
  f.inputs.clearHistory();
  await expect(ask({action:"read",ref:generation + ":input/prior"})).rejects.toThrow("清空");
  vi.spyOn(f.ledger,"notices").mockReturnValue([{timestamp:instant-1,sequence:1},{timestamp:instant,sequence:2},{timestamp:instant-1,sequence:3}] as ReturnType<MintBotHandoff["notices"]>);
  expect(f.timeline.legacyCutoff(instant)).toBe(1);
});

it("invalidates the same request's lookup when a later append branches away",async()=>{
  const f=fixture();f.add("now","search",instant);
  const u=message("u",null,"user","original",instant-3);
  f.writeJournal([u,message("first","u","assistant","first branch",instant-2)]);
  const ask=await f.tool(), hit=(await ask({action:"search",query:"first branch"})).matches[0];
  const {appendFileSync}=await import("node:fs");
  appendFileSync(f.journal,JSON.stringify(message("another","u","assistant","different branch",instant-1))+"\n");
  await expect(ask({action:"read",ref:hit.ref})).rejects.toThrow("有效分支");
});

it("previews queued and saved images without putting image bytes in each history response",async()=>{
  const f=fixture();
  const png="iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6pG0AAAAASUVORK5CYII=";
  const selected=uploadedAttachment({name:"样本图.png",type:"image/png",data:Uint8Array.from(Buffer.from(png,"base64")).buffer});
  const notes=uploadedAttachment({name:"备注、附件.txt",type:"text/plain",data:new TextEncoder().encode("(image)").buffer});
  const requestId="photo";
  f.inputs.accept({id:requestId,text:"看看这张图",files:[selected,notes]});
  const page=await f.timeline.page();
  expect(page.messages).toMatchObject([{ref:generation + ":input/photo",attachedFileNames:[notes.name],imageCount:1}]);
  expect(JSON.stringify(page)).not.toContain(png);
  expect(await f.timeline.sentImages(page.messages[0].ref)).toEqual([selected.image]);

  expect(f.inputs.claimNext()?.id).toBe(requestId);
  const prompt=attachmentPrompt("看看这张图",[selected,notes]);
  const raw=message("photo-entry","begin","user",prompt.text,instant+2);
  f.writeJournal([marker("begin",null,requestId,instant),{
    ...raw,message:{...raw.message,content:[{type:"text",text:prompt.text},...prompt.images]},
  }]);
  const saved=readFileSync(f.journal,"utf8").replaceAll("\n","\r\n");
  writeFileSync(f.journal,saved);
  f.inputs.finish(requestId,"done");

  const reopened=new MintBotTimeline(f.journal,f.root,generation,f.inputs,f.ledger);
  expect((await reopened.page()).messages).toMatchObject([{ref:page.messages[0].ref,attachedFileNames:[notes.name],imageCount:1}]);
  expect(await reopened.sentImages(page.messages[0].ref)).toEqual([selected.image]);
  expect(await reopened.sentImages("cleared:input/photo")).toEqual([]);
  expect(readFileSync(f.journal,"utf8")).toBe(saved);
  f.inputs.clearHistory();
  expect(await reopened.sentImages(page.messages[0].ref)).toEqual([]);
});

it("keeps actual delivered files available without displaying the private spoken request or duplicate file lines",async()=>{
  const f=fixture(),request=randomUUID(),call=randomUUID();
  f.inputs.accept({id:request,clientId:"local",callId:call,relayDelivery:"chat",text:"请把文件发给我",files:[]});
  f.inputs.claimNext();
  const file=path.join(f.root,"result.txt");
  f.inputs.saveFile(request,1,file,"create","synthetic report",()=>{
    writeFileSync(file,"synthetic report");const st=statSync(file,{bigint:true});return {identity:st.dev+":"+st.ino};},()=>false);
  f.inputs.finish(request,"done");
  const first=await f.timeline.page();
  expect(first.messages).toHaveLength(1);expect(first.messages[0]).toMatchObject({role:"assistant",text:"",files:[{path:file}]});
  expect(await f.timeline.replyCount()).toBe(1);
  expect(await f.timeline.voiceReply(request)).toMatchObject({hasFiles:true,published:true});
  const t=Date.now();
  f.writeJournal([marker("mark",null,request,t),message("q","mark","user","请把文件发给我",t),
    message("r","q","assistant","文件在这里。",t+1)]);
  const next=await f.timeline.page();expect(next.messages).toHaveLength(1);
  expect(next.messages[0]).toMatchObject({role:"assistant",text:"文件在这里。",files:[{path:file}]});
});

it("pins only canonical visible assistant replies in this generation; reopening persists, clearing forgets", async()=>{
  const f=fixture();
  f.add("a","question",instant-1);
  f.writeJournal([marker("m",null,"a",instant-1),message("u","m","user","question",instant-1),message("r","u","assistant","answer",instant)]);
  const ref=generation+":pi/journal/r";
  expect(await f.timeline.pinTarget(ref)).toBe(true);
  for(const invalid of [generation+":input/a",generation+":pi/r","foreign:pi/journal/r",generation+":pi/other/r"])
    expect(await f.timeline.pinTarget(invalid)).toBe(false);
  f.inputs.setPin(ref,true);f.inputs.setPin(ref,true);
  expect(await f.timeline.pinnedReplies()).toMatchObject([{ref,text:"answer"}]);
  expect(new MintBotInputs(f.root,generation).pinRefs()).toEqual([ref]);
  expect(new MintBotInputs(f.root,randomUUID()).pinRefs()).toEqual([]);
  f.inputs.clearHistory();expect(f.inputs.pinRefs()).toEqual([]);
});

it("keeps typed confirmation items separate from chat pins, with stable scoped IDs",()=>{
  const f=fixture(), other=new MintBotInputs(f.root,randomUUID());
  const ref=generation+":pi/journal/reply";
  const id=f.inputs.addPinChecklist(ref,["A","B"]);
  expect(f.inputs.addPinChecklist(ref,["A","B"])).toBe(id);
  const [card]=f.inputs.pinChecklists(),first=card!.items[0]!,second=card!.items[1]!;
  expect(f.inputs.pinRefs()).toEqual([]);
  expect(other.setPinItem(id,first.id,true)).toBe(false);
  expect(f.inputs.setPinItem(id,first.id,true)).toBe(true);
  expect(f.inputs.setPinItem(id,second.id,true)).toBe(true);
  expect(f.inputs.setPinItem(id,first.id,false)).toBe(true);
  expect(new MintBotInputs(f.root,generation).pinChecklists()[0]?.items.map(i=>i.checked)).toEqual([false,true]);
  f.inputs.setPin(ref,true);
  expect(f.inputs.removePinChecklist(id)).toBe(true);
  expect(f.inputs.pinRefs()).toEqual([ref]);
  expect(f.inputs.setPinItem(id,first.id,true)).toBe(false);
  f.inputs.addPinChecklist(ref,["new"]);f.inputs.clearHistory();expect(f.inputs.pinChecklists()).toEqual([]);
});
