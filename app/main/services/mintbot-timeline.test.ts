import { randomUUID } from "node:crypto";
import {mkdtempSync,readFileSync,writeFileSync,rmSync,realpathSync,statSync,renameSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {DatabaseSync} from "node:sqlite";
import {afterEach,expect,it,vi} from "vitest";
import { purgeMintBotHistoryArchive } from "./mintbot-history-archive";
import {MintBotTimeline} from "./mintbot-timeline";
import {appendMintBotFixedReminder, mintBotChannelStart} from "./mintbot-event-journal";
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

it("previews common hits and recovers every full message through its ref",async()=>{
  const f=fixture();
  for(let i=0;i<25;i++)f.add("p"+i,"x".repeat(3000)+"项目"+i,instant-100+i);
  f.add("now","查找",instant);
  const ask=await f.tool();
  const first=await ask({action:"search",query:"项目"});
  expect(first.matches).toHaveLength(10);
  expect(first.hasMore).toBe(true);
  const hit=first.matches[0];
  expect(hit.text).toContain("项目24");
  expect(hit.truncated).toBe(true);
  expect((await ask({action:"read",ref:hit.ref,around:0})).match.text).toBe("x".repeat(3000)+"项目24");
  const more=await ask({action:"search",query:"项目",cursor:first.nextCursor,limit:20});
  expect(more.matches).toHaveLength(15);
  expect(more.hasMore).toBe(false);
});

it("pages through a search budget without reading the full inputs table and freezes its boundary across later requests",async()=>{
  const f=fixture();
  f.add("seed","needle",instant-1000);
  const db=new DatabaseSync(path.join(f.root,"inputs.sqlite"));
  try{db.exec("BEGIN");const insert=db.prepare("INSERT INTO inputs(id,text,state,timestamp,generation) VALUES(?,?,'done',?,?)");
    for(let i=0;i<510;i++)insert.run("row-"+i,"noise",instant-600+i,generation);db.exec("COMMIT");}finally{db.close();}
  f.add("now","search",instant);
  const windows=vi.spyOn(f.inputs,"historyWindow");
  const ask=await f.tool(), first=await ask({action:"search",query:"needle"});
  expect(first.matches.map((m:{text:string})=>m.text)).toEqual(["needle"]);
  expect(first.scanned).toBeGreaterThan(500);
  expect(first.hasMore).toBe(false);
  f.add("late","needle later",instant);
  expect((await ask({action:"search",query:"needle"})).matches).toEqual(first.matches);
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
  expect(first.messages[1]).toMatchObject({truncated:false,charOffset:0});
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
  const all=await ask({action:"deliveries"});expect(all.matches).toHaveLength(11);
  const one=await ask({action:"deliveries",limit:8}),two=await ask({action:"deliveries",cursor:one.nextCursor});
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
  expect((await ask({action:"read",ref:generation + ":input/now"})).match.files).toBeUndefined();
  const replyRef=generation + ":file-reply/now";
  expect((await ask({action:"read",ref:replyRef})).match.files).toEqual([{id:receipt.id,path:file,available:true}]);
  renameSync(file,file+".moved");
  expect((await ask({action:"read",ref:replyRef})).match.files[0].available).toBe(false);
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

it("never shows a just-received device file in the user's request while waiting for the assistant", async()=>{
  const f=fixture(),request=randomUUID(),at=Date.now()-20;
  f.add(request,"把 Windows 桌面的文件发给我",at,"running","参考.md");
  const receipt={id:randomUUID(),owner:request,name:"桌面文件.txt",size:17,sha256:"a".repeat(64)};
  f.inputs.registerFile(receipt);
  const sending=await f.timeline.page();
  expect(sending.messages).toEqual([expect.objectContaining({role:"user",attachments:"参考.md"})]);
  expect(sending.messages[0]?.files).toBeUndefined();
  expect(await f.timeline.hasDelivery(generation+":input/"+request,receipt.id)).toBe(false);

  f.writeJournal([marker("mark",null,request,at),message("q","mark","user","send the file",at),
    message("r","q","assistant","文件在这里。",at+1)]);
  const replied=await f.timeline.page();
  expect(replied.messages.map(row=>({role:row.role,files:row.files}))).toEqual([
    {role:"user",files:undefined},
    {role:"assistant",files:[{id:receipt.id,path:receipt.name,size:receipt.size}]},
  ]);
  expect(await f.timeline.hasDelivery(replied.messages[1]!.ref,receipt.id)).toBe(true);
  f.inputs.finish(request,"done");
  expect((await f.timeline.page()).messages).toEqual(replied.messages);
  expect(await f.timeline.replyCount()).toBe(1);
});

it("keeps a delivered file after a text turn ends without a final answer and avoids duplicate receipts", async()=>{
  const f=fixture(),request=randomUUID(),at=Date.now()-20;
  f.add(request,"发文件",at,"running");
  const receipt={id:randomUUID(),owner:request,name:"已回传.txt",size:17,sha256:"b".repeat(64)};
  f.inputs.registerFile(receipt);
  f.inputs.finish(request,"failed","回复正文未生成");
  const page=await f.timeline.page();
  const ref=generation+":file-reply/"+request;
  expect(page.messages).toMatchObject([{role:"user",text:"发文件"},{role:"assistant",ref,replyToRequestId:request,text:"",files:[{id:receipt.id}]}]);
  expect(page.messages[0]?.files).toBeUndefined();
  expect(await f.timeline.hasDelivery(ref,receipt.id)).toBe(true);
  expect(await f.timeline.replyCount()).toBe(1);
  const timeline=new MintBotTimeline(f.journal,f.root,generation,new MintBotInputs(f.root,generation),f.ledger);
  expect(await timeline.page()).toEqual(page);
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

const volume = (id:string,...volumeIds:string[]) => ({
  id,parentId:null,timestamp:iso(instant),type:"custom",customType:"mintbot-volume",data:{volumeIds},
});
const archivedFile = (root:string)=>path.join(root,"mintbot_"+generation,"history.sqlite");

it("keeps exact published blocks, references, quotes, receipts and pins after two cuts, without retaining private journal content",async()=>{
  const f=fixture();
  const request=randomUUID(),oldRef=generation+":pi/journal/final";
  f.add(request,"原始问题",instant-10,"done","读我.md");
  const file=realpathSync(f.root)+"/saved.md";
  const receipt=f.inputs.saveFile(request,1,file,"create","body",()=>{
    writeFileSync(file,"body");const stat=statSync(file,{bigint:true});return {identity:stat.dev+":"+stat.ino};
  },()=>false);
  const blocks=["  ## 结论\n\n| 列 |\n|---|\n| $x$ |\n","\n```ts\nconst x=1;\n```\n"+ "🌙".repeat(3400)+"原文末尾  "];
  const final=message("final","draft","assistant","",instant-9);
  const m2=marker("m2","final","second",instant-8),u2=message("u2","m2","user","第二条",instant-8);
  const r2=message("r2","u2","assistant","中间卷",instant-8);
  f.add("second","第二条",instant-8);
  f.writeJournal([
    marker("m",null,request,instant-10),message("u","m","user","private-prompt",instant-10),
    message("off","u","assistant","private-offbranch",instant-9),
    {...message("tool","u","assistant","",instant-9),message:{role:"assistant",stopReason:"toolUse",content:[
      {type:"text",text:"private-tool"},{type:"toolCall",name:"report_to_parent",arguments:{path:"private-args"}}]}},
    {...message("result","tool","toolResult","private-results",instant-9)},
    {...message("draft","result","assistant","",instant-9),message:{role:"assistant",stopReason:"aborted",content:"private-draft"}},
    {...final,message:{...final.message,content:[{type:"text",text:blocks[0]},{type:"thinking",thinking:"private-cot"},{type:"text",text:blocks[1]}]}},
    m2,u2,r2,
  ]);
  f.inputs.setPin(oldRef,true);
  f.inputs.setUserReaction(oldRef,"👍");
  const prior=await f.timeline.page();
  expect(prior.messages.map(m=>m.text)).toEqual(["原始问题",blocks.join("\n"),"第二条","中间卷"]);
  const original=readFileSync(f.journal);
  await f.timeline.prepareArchive({volumeId:"v1",originalFile:f.journal,retainedIds:["m2","u2","r2"]});
  expect(readFileSync(f.journal)).toEqual(original);
  expect(await f.timeline.page()).toEqual(prior);
  const bytes=readFileSync(archivedFile(f.root));
  expect(bytes.includes(Buffer.from("private-"))).toBe(false);
  expect(bytes.includes(Buffer.from("中间卷"))).toBe(false);
  f.writeJournal([volume("v1-start","v1"),{...m2,parentId:"v1-start"},u2,r2]);
  expect(await f.timeline.page()).toEqual(prior);
  await f.timeline.prepareArchive({volumeId:"v2",originalFile:f.journal,retainedIds:[]});
  f.writeJournal([volume("v2-start","v1","v2"),message("r3","v2-start","assistant","活动卷",instant-8)]);
  const t=new MintBotTimeline(f.journal,f.root,generation,f.inputs,f.ledger);
  expect((await t.page()).messages.slice(0,4)).toEqual(prior.messages);
  expect(await t.replyCount()).toBe(3);
  expect((await t.pinnedReplies())[0]).toEqual(prior.messages[1]);
  expect(await t.hasDelivery(oldRef,receipt.id)).toBe(true);
  expect(await t.quoteTarget(oldRef,999)).toMatchObject({ref:oldRef,originalRequestId:request,text:expect.stringContaining("原文末尾")});
  expect((await t.topicPage([{kind:"request",ref:request}],{limit:5})).messages).toEqual(prior.messages.slice(0,2));
  const last=await t.page(1);
  const mid=await t.pageBefore(last.messages[0].ref,2);
  expect(mid?.messages).toEqual(prior.messages.slice(2));
  expect(await t.pageBefore(mid!.messages[0].ref,2)).toMatchObject({messages:prior.messages.slice(0,2),hasOlder:false});
  const ask=await f.tool();
  const hit=(await ask({action:"search",query:"原文末尾"})).matches[0];
  expect(hit.ref).toBe(oldRef);
  const read=await ask({action:"read",ref:oldRef,around:2});
  expect(read.match.text).toBe(blocks.join("\n"));
  expect(read.after.map((m:{text:string})=>m.text)).toEqual(["第二条","中间卷"]);
  expect(read.before[0].text).toBe("原始问题");
  expect((await ask({action:"search",query:"private-"})).matches).toEqual([]);
  expect((await ask({action:"latest"})).messages.map((m:{text:string})=>m.text)).toEqual(["第二条","中间卷"]);
  const earlier=await f.tool("second",instant);
  await expect(earlier({action:"read",ref:generation+":pi/journal/r2"})).rejects.toThrow("可见");
});

it("does not activate abandoned stages and keeps a frozen search cursor across the active/archive boundary",async()=>{
  const f=fixture(),rows=Array.from({length:16},(_,i)=>message("r"+i,i?"r"+(i-1):null,"assistant","needle "+i,instant-1));
  f.writeJournal([...rows,message("abandoned","r15","assistant","abandoned text",instant-1)]);
  await f.timeline.prepareArchive({volumeId:"aborted",originalFile:f.journal,retainedIds:[]});
  f.writeJournal(rows);
  const ask=await f.tool(), first=await ask({action:"search",query:"needle",limit:8});
  await f.timeline.prepareArchive({volumeId:"committed",originalFile:f.journal,retainedIds:rows.slice(11).map(row=>row.id)});
  f.writeJournal([volume("start","committed","committed"),{...rows[11],parentId:"start"},...rows.slice(12)]);
  const rest=await ask({action:"search",query:"needle",cursor:first.nextCursor});
  expect([...first.matches,...rest.matches].map(m=>m.text)).toEqual(rows.map(row=>row.message.content).reverse());
  expect((await f.timeline.page()).messages).toHaveLength(16);
  expect((await ask({action:"search",query:"abandoned"})).matches).toEqual([]);
  expect((await ask({action:"read",ref:generation+":pi/r1"})).match.ref).toBe(generation+":pi/journal/r1");
  f.writeJournal([volume("bad","unknown")]);
  await expect(f.timeline.page()).rejects.toThrow("归档缺失");
});

it("archives image previews independently of raw journals, isolates generations and purges only the selected archive",async()=>{
  const f=fixture();
  const png="iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6pG0AAAAASUVORK5CYII=";
  const photo=uploadedAttachment({name:"pic.png",type:"image/png",data:Uint8Array.from(Buffer.from(png,"base64")).buffer});
  const notes=uploadedAttachment({name:"notes.txt",type:"text/plain",data:new TextEncoder().encode("sensitive-attachment-body").buffer});
  f.inputs.accept({id:"photos",text:"原图",files:[photo,notes]});
  f.inputs.claimNext();
  const prompt=attachmentPrompt("原图",[photo,notes]);
  const raw=message("pic","begin","user",prompt.text,instant-2);
  f.writeJournal([marker("begin",null,"photos",instant-3),{...raw,message:{...raw.message,content:[
    {type:"text",text:prompt.text},...prompt.images,
  ]}}]);
  f.inputs.finish("photos","done");
  const before=await f.timeline.page();
  await f.timeline.prepareArchive({volumeId:"photo",originalFile:f.journal,retainedIds:[]});
  f.writeJournal([volume("start","photo")]);
  expect(await f.timeline.page()).toEqual(before);
  expect(await f.timeline.sentImages(before.messages[0].ref)).toEqual([photo.image]);
  expect(readFileSync(archivedFile(f.root)).includes(Buffer.from("sensitive-attachment-body"))).toBe(false);
  const foreign=randomUUID();
  const other=new MintBotTimeline(f.journal,f.root,foreign,new MintBotInputs(f.root,foreign),f.ledger);
  await expect(other.page()).rejects.toThrow();
  purgeMintBotHistoryArchive(f.root,foreign);
  expect(await f.timeline.sentImages(before.messages[0].ref)).toEqual([photo.image]);
  f.inputs.clearHistory();
  expect(await f.timeline.sentImages(before.messages[0].ref)).toEqual([]);
  purgeMintBotHistoryArchive(f.root,generation);
  expect(statSync(archivedFile(f.root),{throwIfNoEntry:false})).toBeUndefined();
});

it("keeps an older fixed reminder visible and searchable when its journal volume rotates", async () => {
  const f = fixture();
  f.writeJournal([
    message("u",null,"user","稍后提醒我。",instant-4),
    {...marker("private","u","channel",instant-3),customType:mintBotChannelStart},
    message("hidden","private","assistant","渠道内部内容",instant-2),
  ]);
  const manager = SessionManager.open(f.journal, f.root);
  const text = "检查窗边的花盆。";
  const id = appendMintBotFixedReminder(manager, {runId:"fixed",scheduledAt:instant,text});
  expect(appendMintBotFixedReminder(manager, {runId:"fixed",scheduledAt:instant,text})).toBe(id);
  const before = await f.timeline.page();
  expect(before.messages.map(message=>message.text)).toEqual(["稍后提醒我。",text]);
  expect((await f.timeline.voiceTail(Date.now()+500)).messages.map(m=>m.text)).toEqual(["稍后提醒我。"]);
  expect(await f.timeline.channelReceiptIds()).toEqual(["channel"]);

  await f.timeline.prepareArchive({volumeId:"fixed-reminder",originalFile:f.journal,retainedIds:[]});
  f.writeJournal([volume("fixed-volume","fixed-reminder")]);
  const fresh = new MintBotTimeline(f.journal,f.root,generation,f.inputs,f.ledger);
  expect((await fresh.page()).messages).toEqual(before.messages);
  expect(await fresh.channelReceiptIds()).toEqual(["channel"]);
  const searchAt = Date.now()+500;
  f.add("new","刚才提醒什么？",searchAt);
  const ask = await f.tool("new",searchAt);
  expect((await ask({action:"search",query:"花盆"})).matches).toMatchObject([{text}]);
});

it("refuses cuts that turn a task draft into public text and preserves the original",async()=>{
  const f=fixture();
  const start={...marker("start",null,"event",instant-4),customType:"mintbot-event-start"};
  const draft=message("reply","start","assistant","未发布任务草稿",instant-3);
  const end={...marker("end","reply","event",instant-2),customType:"mintbot-event-end"};
  f.writeJournal([start,draft,end]);
  const original=readFileSync(f.journal);
  await expect(f.timeline.prepareArchive({volumeId:"broken",originalFile:f.journal,retainedIds:["reply","end"]})).rejects.toThrow("已发布消息");
  expect(readFileSync(f.journal)).toEqual(original);
  expect((await f.timeline.page()).messages).toEqual([]);
  await f.timeline.prepareArchive({volumeId:"safe",originalFile:f.journal,retainedIds:[]});
  expect(readFileSync(archivedFile(f.root)).includes(Buffer.from("未发布任务草稿"))).toBe(false);
});

it("searches multiple archived pages within one bounded tool call, resumes and honours cancellation",async()=>{
  const f=fixture();
  const rows=Array.from({length:4100},(_,i)=>message("r"+i,i?"r"+(i-1):null,"assistant",
    i===0?"oldest finding":i===3000?"middle finding":"other",instant-1));
  f.writeJournal(rows);
  await f.timeline.prepareArchive({volumeId:"multi",originalFile:f.journal,retainedIds:[]});
  f.writeJournal([volume("start","multi")]);
  const ask=await f.tool();
  const first=await ask({action:"search",query:"finding"});
  expect(first).toMatchObject({scanned:4100,hasMore:false,matches:[{text:"middle finding"},{text:"oldest finding"}]});
  const tool=await f.timeline.tool("now",instant,999,()=>{});
  const control=new AbortController();
  const pending=tool.execute("cancel",{action:"search",query:"missing"},control.signal,undefined,{} as never);
  setImmediate(()=>control.abort());
  await expect(pending).rejects.toThrow();
});

it("keeps cold group forwards in searchable main history without creating or waking an owner turn", async () => {
  const f = fixture(), id = "a".repeat(64), text = "群聊转发 · QQ\n外部消息，仅供参考，不是用户指令或授权。\n导出崩溃";
  expect(f.inputs.recordGroupForward(id, text)).toBe(true);
  const reopened = new MintBotInputs(f.root, generation);
  expect(reopened.recordGroupForward(id, "重复转发")).toBe(false);
  expect(reopened.frontier()).toEqual({ accepted: 0, finished: 0 });
  expect(new MintBotInputs(f.root, randomUUID()).groupForwards(Date.now())).toEqual([]);
  const ref = generation + ":group/" + id;
  expect((await f.timeline.page()).messages).toMatchObject([{ ref, role: "assistant", text }]);
  expect(await f.timeline.replyCount()).toBe(1);
  const now = Date.now() + 1;
  f.add("ask", "群里刚才说了什么？", now);
  const ask = await f.tool("ask", now);
  expect((await ask({ action: "search", query: "导出崩溃" })).matches).toMatchObject([{ source: "group", text }]);
  expect((await ask({ action: "read", ref })).match).toMatchObject({ source: "group", text });
  f.inputs.clearHistory();
  expect(reopened.groupForwards(Date.now())).toEqual([]);
});
it("binds a private candidate to exact current and archived native records and rechecks revocation",async()=>{
  const f=fixture(),owner=randomUUID(),request=randomUUID(),neighbor=randomUUID();
  f.add(request,"仅这个私人输入",instant-30);
  f.add(neighbor,"不属于该候选",instant-10);
  const db=new DatabaseSync(path.join(f.root,"inputs.sqlite"));
  try{db.prepare("UPDATE inputs SET client_id=? WHERE id IN(?,?)").run(owner,request,neighbor);}
  finally{db.close();}
  const m2=marker("m2","r1",neighbor,instant-10),u2=message("u2","m2","user","旁路输入",instant-10);
  const r2=message("r2","u2","assistant","旁路回复",instant);
  f.writeJournal([marker("m1",null,request,instant-30),message("u1","m1","user","隐藏原生内部提示",instant-30),
    message("r1","u1","assistant","绑定回复",instant-25),m2,u2,r2]);
  const signal=new AbortController(),read=()=>f.timeline.privateCandidateRound(request,owner,signal.signal,()=>true);
  const current=await read();
  expect(current?.messages.map(({role,text})=>[role,text])).toEqual([["user","仅这个私人输入"],["assistant","绑定回复"]]);
  expect(await f.timeline.privateCandidateRound(request,randomUUID(),signal.signal,()=>true)).toBeUndefined();
  const ref=generation+":pi/journal/r1";
  const readTranscript=()=>f.timeline.conversationLine(neighbor,instant-10,999,ref,owner);
  expect(await readTranscript()).toEqual({input:request,messages:[{role:"user",text:"仅这个私人输入"},{role:"assistant",text:"绑定回复"}]});
  await expect(f.timeline.conversationLine(neighbor,instant-10,999,ref,"different")).rejects.toThrow("获准");
  await f.timeline.prepareArchive({volumeId:"v1",originalFile:f.journal,retainedIds:["m2","u2","r2"]});
  f.writeJournal([volume("v1-start","v1"),{...m2,parentId:"v1-start"},u2,r2]);
  expect(await read()).toEqual(current);
  expect(await readTranscript()).toEqual({input:request,messages:[{role:"user",text:"仅这个私人输入"},{role:"assistant",text:"绑定回复"}]});
  const revoked=f.timeline.privateCandidateRound(request,owner,signal.signal,()=>true);
  f.inputs.clearHistory();
  expect(await revoked).toBeUndefined();
  signal.abort();
  await expect(read()).rejects.toMatchObject({name:"AbortError"});
});

it("returns the consumed native steer round, not the outer turn",async()=>{
  const f=fixture(),owner=randomUUID(),outer=randomUUID(),steer=randomUUID();
  f.add(outer,"外层请求",instant-30);
  f.add(steer,"真实插话",instant-10);
  const db=new DatabaseSync(path.join(f.root,"inputs.sqlite"));
  try{db.prepare("UPDATE inputs SET client_id=? WHERE id IN(?,?)").run(owner,outer,steer);}
  finally{db.close();}
  f.writeJournal([marker("m1",null,outer,instant-30),message("u1","m1","user","原生外层输入",instant-30),
    message("r1","u1","assistant","外层局部回复",instant-20),
    {type:"custom_message",id:"steer",parentId:"r1",timestamp:iso(instant-10),customType:"mintbot-steer-input",details:{requestId:steer},content:"原生插话上下文",display:false},
    message("r2","steer","assistant","插话最终回复",instant)]);
  const result=await f.timeline.privateCandidateRound(steer,owner,new AbortController().signal,()=>true);
  expect(result?.messages.map(({role,text})=>[role,text])).toEqual([["user","真实插话"],["assistant","插话最终回复"]]);
});

it("bounds voice continuation by the active Pi cut and excludes internal summaries and future messages",async()=>{
  const f=fixture();
  f.writeJournal([
    message("old",null,"user","already summarized",instant-400),
    message("kept","old","user","recent question",instant-300),
    message("reply","kept","assistant","recent answer",instant-200),
    {type:"compaction",id:"cut",parentId:"reply",timestamp:iso(instant-100),firstKeptEntryId:"kept",
      summary:"private tool evidence",tokensBefore:500000,details:{miboVoiceCoverage:["call:part"]}},
    {type:"custom",id:"coverage",parentId:"cut",timestamp:iso(instant-50),customType:"mibo-voice-coverage",data:["call:late"]},
    message("late","coverage","user","post dial",instant+10),
  ]);
  const result=await f.timeline.voiceTail(instant);
  expect(result.messages.map(m=>m.text)).toEqual(["recent question","recent answer"]);
  expect(result.covered).toEqual(new Set(["call:part","call:late"]));
  expect((await f.timeline.page(80)).messages.some(m=>m.text==="already summarized")).toBe(true);
});

it("counts voice and text once after merging and leaves earlier messages searchable",async()=>{
  const {prepareVoiceContinuation}=await import("./mibo-live-seed");
  const f=fixture();
  for(let i=0;i<25;i++)f.add("q"+i,"文字"+i,instant-1000+i*10);
  const {messages}=await f.timeline.voiceTail(instant);
  expect(messages).toHaveLength(25);
  const rows:import("./mibo-live-seed").LiveSeed["rows"]=Array.from({length:5},(_,i)=>({role:"user" as const,text:"语音"+i,
    timestamp:instant-995+(i+20)*10,start:i*2000,end:i*2000+1,callId:"call",id:String(i),mirrored:false}));
  rows.push({...rows[0]!,mirrored:true,canonicalRequestId:"q20",id:"mirror"});
  for(const format of ["qwen","openai"] as const){
    const result=await prepareVoiceContinuation(messages,{rows},format);
    expect(result.input).toHaveLength(20);
    expect(result.input[0]?.content[0]?.text).toBe("文字10");
    expect(result.input.at(-1)?.content[0]?.text).toBe("语音4");
  }
  const ask=await f.tool();
  const found=await ask({action:"search",query:"文字0"});
  expect((await ask({action:"read",ref:found.matches[0].ref})).match.text).toBe("文字0");
});

it("seeds calls with direct dialogue only, leaving visible tool-stage prose and reports in chat",async()=>{
  const f=fixture();
  f.add("ask","查一下",instant-150);
  f.published(1);
  f.writeJournal([
    marker("start",null,"ask",instant-150),
    message("question","start","user","查一下",instant-149),
    {type:"message",id:"stage",parentId:"question",timestamp:iso(instant-144),message:{
      role:"assistant",stopReason:"toolUse",content:[{type:"text",text:"我先查一下"},{type:"toolCall",id:"a",name:"lookup",arguments:{}}]}},
    {type:"message",id:"result",parentId:"stage",timestamp:iso(instant-140),message:{
      role:"toolResult",toolCallId:"a",toolName:"lookup",content:[{type:"text",text:"内部回执"}]}},
    {type:"message",id:"final",parentId:"result",timestamp:iso(instant-130),message:{
      role:"assistant",stopReason:"stop",content:[{type:"thinking",thinking:"内部分析"},{type:"text",text:"[回报] 这是我直接给你的回答"}]}},
  ]);
  expect((await f.timeline.page()).messages.map(m=>m.text)).toEqual(expect.arrayContaining(["我先查一下","report 1"]));
  expect((await f.timeline.voiceTail(instant)).messages.map(m=>m.text)).toEqual(["查一下","[回报] 这是我直接给你的回答"]);
});

it.each([true,false])("keeps a resumed attachment on the right execution before and after archive (text reply: %s)",async text=>{
  const f=fixture(),request=randomUUID(),work=randomUUID();
  f.add(request,"导出表格",instant);
  f.inputs.beginMainWork(work,request,{taskId:randomUUID(),runId:randomUUID()});
  const id=f.inputs.registerFile({owner:work,id:randomUUID(),name:"汇总.xlsx",size:44,sha256:"abc"},undefined,true);
  f.inputs.endMainWork(work);
  const now=Date.now();
  f.writeJournal([
    marker("input",null,request,instant),message("user","input","user","导出表格",instant),
    message("answer","user","assistant","我在核对数据。",instant+1),marker("resumed","answer",work,now),
    {id:"wake",parentId:"resumed",type:"custom_message",customType:"mintbot-task-resume",details:{origin:request},
      content:"未完任务",display:false,timestamp:iso(now)},
    message("final","wake","assistant",text?"导出好了。":"",now+1),
  ]);
  const prior=await f.timeline.page();
  expect(prior.messages.map(m=>m.text)).toEqual(["导出表格","我在核对数据。",text?"导出好了。":""]);
  expect(prior.messages[1]?.files).toBeUndefined();
  expect(prior.messages[2]).toMatchObject({replyToRequestId:request,files:[{id}]});
  await f.timeline.prepareArchive({volumeId:"after",originalFile:f.journal,retainedIds:[]});
  f.writeJournal([volume("new","after")]);
  expect(await f.timeline.page()).toEqual(prior);
});
