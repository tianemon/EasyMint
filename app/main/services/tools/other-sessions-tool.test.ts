import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {afterEach,beforeEach,expect,it,vi} from "vitest";
import {createOtherSessionsTool} from "./other-sessions-tool";
const fixture=vi.hoisted(()=>({hits:[] as Array<{tool:"easymint"|"claude"|"codex";file:string;mtime:number;title?:string}>}));
vi.mock("../pi-sdk",()=>({getDefineToolFn:async()=>(definition:unknown)=>definition}));
vi.mock("../../utils/paths",()=>({emAgentDir:()=>"/synthetic-agent",emHome:()=>"/synthetic-em",getResourcesDir:()=>"/synthetic-resources"}));
vi.mock("../memory/tool-sessions",async importOriginal=>({...await importOriginal<typeof import("../memory/tool-sessions")>(),discoverSessions:()=>fixture.hits}));
let root:string;
beforeEach(()=>{root=fs.mkdtempSync(path.join(os.tmpdir(),"em-other-session-test-"));fixture.hits=[];});
afterEach(()=>fs.rmSync(root,{recursive:true,force:true}));
const row=(text:string)=>JSON.stringify({type:"message",message:{role:"assistant",content:[{type:"text",text}],stopReason:"stop"}});
function source(texts:string[]){const file=path.join(root,"session.jsonl");fs.writeFileSync(file,JSON.stringify({type:"session",version:3,cwd:root})+"\n"+texts.map(row).join("\n")+"\n");fixture.hits=[{tool:"easymint",file,mtime:Date.now()}];return file;}
async function toolWithRef(){const tool=await createOtherSessionsTool(root),execute=async(params:Record<string,unknown>)=>{const result=await tool.execute("test",params,new AbortController().signal,undefined,{} as never);const text=result.content[0];if(text.type!=="text")throw new Error("Expected text");return JSON.parse(text.text);};const listed=await execute({action:"list"});return {execute,ref:listed.sessions[0].sessionRef};}
it("reads all assistant records in order or a caller-selected range",async()=>{
 source(["FIRST","SECOND","THIRD"]);const {execute,ref}=await toolWithRef();
 const read=(extra:object)=>execute({action:"read",sessionRef:ref,...extra});
 expect((await read({})).text).toBe("FIRST\n\nSECOND\n\nTHIRD");
 expect((await read({query:"second"})).text).toBe("SECOND");
 expect((await read({maxChars:5})).text).toBe("FIRST");
});
it("keeps every line of a Unicode answer",async()=>{
 const original="第一行🙂\n".repeat(600);source([original]);const {execute,ref}=await toolWithRef();
 expect((await execute({action:"read",sessionRef:ref})).text).toBe(original);
});
it("rejects arbitrary paths, replaced files, and changed project ownership on the same file",async()=>{
 const file=source(["PRIVATE_OTHER_PROJECT"]),{execute,ref}=await toolWithRef();await expect(execute({action:"read",file})).rejects.toThrow("sessionRef");
 fs.writeFileSync(file,JSON.stringify({type:"session",version:3,cwd:path.join(root,"foreign")})+"\n"+row("PRIVATE_OTHER_PROJECT")+"\n");await expect(execute({action:"read",sessionRef:ref})).rejects.toThrow("所属项目");
 const replacement=path.join(root,"replacement.jsonl");fs.writeFileSync(replacement,JSON.stringify({cwd:root})+"\n"+row("REPLACED"));fs.renameSync(replacement,file);await expect(execute({action:"read",sessionRef:ref})).rejects.toThrow("已变化");
});

it("reads a record larger than the backward I/O block without skipping it", async () => {
  const big = "START🙂" + "占".repeat(385_000) + "TAIL";
  source(["OLDER", big]);
  const { execute, ref } = await toolWithRef();
  const head = await execute({ action: "read", sessionRef: ref });
  expect(head.text).toBe("OLDER\n\n"+big);
  expect(head.nextTextOffset).toBeUndefined();
  const tail = await execute({ action: "read", sessionRef: ref, textOffset: head.text.length - 4 });
  expect(tail.text).toBe("TAIL");
  expect(tail.nextTextOffset).toBeUndefined();
  const prev = await execute({ action: "read", sessionRef: ref, query:"OLDER" });
  expect(prev.text).toBe("OLDER");
});

it("does not silently replace truncated or interrupted assistant text with an older answer", async () => {
  const file = source(["OLDER"]);
  fs.appendFileSync(file, JSON.stringify({
    type: "message", message: { role: "assistant", stopReason: "length", content: [{ type: "text", text: "partial reply" }] },
  }) + "\n");
  const { execute, ref } = await toolWithRef();
  expect((await execute({ action: "read", sessionRef: ref })).text).toBe("OLDER\n\npartial reply");
});

it("separates title browsing from direct full-message search",async()=>{
  const body="HEAD"+"字".repeat(20000)+"NEEDLE";
  source(["not a title",body]);
  fixture.hits[0].title="Export notes";
  const {execute,ref}=await toolWithRef();
  const list=await execute({action:"list",query:"export"});
  expect(list.sessions).toMatchObject([{title:"Export notes",sessionRef:ref}]);
  expect(JSON.stringify(list)).not.toContain("NEEDLE");
  expect((await execute({action:"list",query:"needle"})).sessions).toEqual([]);
  const matches=await execute({action:"search",query:"needle"});
  expect(matches.sessions).toMatchObject([{sessionRef:ref,matches:[expect.stringContaining("NEEDLE")],previews:[{truncated:true,matchIndex:0}]}]);
  expect(matches.sessions[0].matches[0].length).toBeLessThanOrEqual(500);
  expect((await execute({action:"read",sessionRef:ref,query:"needle",matchIndex:0})).text).toBe(body);
  await expect(execute({action:"search",query:"needle",projectPath:path.join(root,"outside")})).rejects.toThrow("指定其他");
});

it("bounds search output and permits complete retrieval of every matched row",async()=>{
 const rows=Array.from({length:60},(_,i)=>"项目"+i+" "+"abc def ".repeat(1000));
 source(rows);
 const {execute,ref}=await toolWithRef();
 const first=await execute({action:"search",query:"项目",maxChars:50});
 expect(first).toMatchObject({total:60,nextMatchOffset:10,hasMore:true});
 expect(first.sessions[0].matches.every((text:string)=>text.length===50)).toBe(true);
 const next=await execute({action:"search",query:"项目",matchOffset:10,limit:50});
 expect(next.hasMore).toBe(false);
 expect(next.sessions[0].previews[0].matchIndex).toBe(10);
 expect((await execute({action:"read",sessionRef:ref,query:"项目",matchIndex:10})).text).toBe(rows[10]);
});
