import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach,beforeEach,expect,it,vi } from "vitest";
import { registerBotHost, type BotHost } from "./mintbot-lifecycle";
import { botConfiguration,botSessionFile,botTaskFile } from "./mintbot-generation";
import { MintBotInputs } from "./mintbot-inputs";

type Handler=(event:Electron.IpcMainInvokeEvent,...args:unknown[])=>unknown;
const fixtures=vi.hoisted(()=>({handlers:new Map<string,Handler>()}));
vi.mock("electron",()=>({app:{isPackaged:false},ipcMain:{handle:(channel:string,fn:Handler)=>{
  if(fixtures.handlers.has(channel))throw new Error("duplicate IPC registration");
  fixtures.handlers.set(channel,fn);
}},BrowserWindow:{fromWebContents:(sender:{owner:unknown})=>sender.owner,getAllWindows:()=>[]}}));

let base:string;
beforeEach(()=>{base=fs.mkdtempSync(path.join(os.tmpdir(),"em-bot-lifecycle-"));fixtures.handlers.clear();});
afterEach(()=>{vi.restoreAllMocks();fs.rmSync(base,{recursive:true,force:true});});

function sender({url="http://localhost:5173/#/project/test",subframe=false}:
    {url?:string;subframe?:boolean}={}){
  const mainFrame={url},owner={isDestroyed:()=>false};
  return {sender:{mainFrame,owner},senderFrame:subframe?{url}:mainFrame} as unknown as Electron.IpcMainInvokeEvent;
}
const call=async(channel:string,input?:unknown,event=sender())=>fixtures.handlers.get("mintbot:"+channel)!(event,input);
const availability=()=>call("availability") as Promise<{enabled:boolean;generation:string;revision:number}>;
function configure(state:{generation:string;revision:number},enabled:boolean,clear:boolean,event?:Electron.IpcMainInvokeEvent){
  return call("configure",{generation:state.generation,revision:state.revision,enabled,clear},event);
}
function gate(){let release!:()=>void;const promise=new Promise<void>(resolve=>{release=resolve;});return {promise,release};}
function seedGeneration() {
  const generation = randomUUID();
  fs.writeFileSync(path.join(base, "control.json"), JSON.stringify({ enabled: true, generation }));
  return generation;
}
function mount(pause=vi.fn(async(_retire:boolean)=>{}),read?:()=>Promise<string>){
  const hosts:BotHost[]=[],resume=vi.fn();
  registerBotHost(base,host=>{
    hosts.push(host);
    host.handle("mintbot:view",()=>read?read():host.generation);
    return {pause,resume};
  });
  return {hosts,pause,resume};
}

it("keeps ordinary EM startup available when the stored Bot generation cannot be trusted", async () => {
  const file=path.join(base,"control.json");
  fs.writeFileSync(file,'{"enabled":false,');
  vi.spyOn(console,"error").mockImplementation(()=>{});
  const {hosts}=mount();
  expect(hosts).toEqual([]);
  await expect(availability()).rejects.toThrow("control.json");
  expect(fs.readFileSync(file,"utf8")).toBe('{"enabled":false,');
});

it("starts with a stable UUID without attaching an obsolete journal or input generation", () => {
  const oldJournal = path.join(base, "conversation.jsonl");
  fs.writeFileSync(oldJournal, "old test history");
  const inputs = new MintBotInputs(base, "initial");
  const requestId = randomUUID();
  inputs.accept({ id: requestId, text: "first request", files: [] });

  const { hosts } = mount();
  const generation = hosts[0]!.generation;
  const file = botSessionFile(base, generation);
  expect(file).toBe(path.join(base, `mintbot_${generation}.jsonl`));
  expect(botConfiguration(base)).toEqual({ enabled: true, generation });
  expect(new MintBotInputs(base, generation).claimNext()).toBeUndefined();
  expect(fs.readFileSync(oldJournal, "utf8")).toBe("old test history");

  fixtures.handlers.clear();
  const restarted = mount();
  expect(botSessionFile(base, restarted.hosts[0]!.generation)).toBe(file);
});

it("freezes the old generation before clearing, then re-enables the new generation and preserves preferences",async()=>{
  const cleared=gate(),started=gate();
  const original = seedGeneration();
  const oldFile=botSessionFile(base,original),profile=path.join(base,"profile.json");
  const soul=path.join(base,"SOUL.md");
  fs.writeFileSync(oldFile,"old dialogue");fs.writeFileSync(profile,"stored profile fixture");
  fs.writeFileSync(soul,"stored personality fixture");
  const previous=new MintBotInputs(base,original),id=randomUUID();
  previous.accept({id,text:"older request",files:[]});
  const {hosts,pause}=mount(vi.fn(async(retire:boolean)=>{expect(retire).toBe(true);started.release();await cleared.promise;}));
  const first=await availability(),pending=configure(first,true,true);
  await started.promise;
  const hold=await availability();
  expect(hold).toMatchObject({enabled:false,revision:first.revision+1});
  expect(hold.generation).not.toBe(first.generation);
  expect(botConfiguration(base)).toMatchObject({generation:hold.generation,purge:original,enabled:true});
  expect(fs.existsSync(oldFile)).toBe(true);
  await expect(call("view")).rejects.toThrow("停用或正在切换");
  const nextFile=botSessionFile(base,hold.generation);
  expect(path.basename(nextFile)).toBe("mintbot_" + hold.generation + ".jsonl");
  fs.mkdirSync(path.dirname(nextFile),{recursive:true});fs.writeFileSync(nextFile,"new dialogue fixture");
  cleared.release();await pending;
  expect(await availability()).toEqual({...hold,enabled:true});
  expect(fs.existsSync(oldFile)).toBe(false);
  expect(fs.readFileSync(nextFile,"utf8")).toBe("new dialogue fixture");
  expect(fs.readFileSync(profile,"utf8")).toBe("stored profile fixture");
  expect(fs.readFileSync(soul,"utf8")).toBe("stored personality fixture");
  expect(previous.has(id)).toBe(true);
  expect(previous.current(id)).toBe(false);
  expect(new MintBotInputs(base,hold.generation).lastHistoryPosition()).toBe(0);
  expect(hosts.map(host=>host.generation)).toEqual([original,hold.generation]);
  expect(pause).toHaveBeenCalledOnce();
  await expect(call("view")).resolves.toBe(hold.generation);
});

it("does not purge a file until the old owner has released it and installs current routes on retry",async()=>{
  const original=seedGeneration();
  const old=botSessionFile(base,original);fs.writeFileSync(old,"old dialogue");
  const pause=vi.fn(async(_retire:boolean)=>{}).mockRejectedValueOnce(new Error("fixture old writer still closing"));
  const {hosts}=mount(pause);
  await expect(configure(await availability(),true,true)).rejects.toThrow("old writer still closing");
  const next=await availability();
  expect(botConfiguration(base)).toMatchObject({generation:next.generation,purge:original});
  expect(next.enabled).toBe(false);
  expect(fs.existsSync(old)).toBe(true);
  expect(hosts).toHaveLength(1);
  await configure(next,true,false);
  expect(await availability()).toEqual({...next,enabled:true});
  expect(pause).toHaveBeenCalledTimes(2);
  expect(hosts.map(host=>host.generation)).toEqual([original,next.generation]);
  expect(fs.existsSync(old)).toBe(false);
  await expect(call("view")).resolves.toBe(next.generation);
});

it("resumes persisted purge on startup and keeps the confirmed enabled state",async()=>{
  const generation=randomUUID(),previous=randomUUID();
  const old=botSessionFile(base,previous);fs.mkdirSync(path.dirname(old),{recursive:true});fs.writeFileSync(old,"old");
  const current=botSessionFile(base,generation);fs.writeFileSync(current,"new");
  fs.writeFileSync(path.join(base,"control.json"),JSON.stringify({enabled:true,generation,purge:previous}));
  const {hosts,pause}=mount();
  expect(await availability()).toEqual({enabled:true,generation,revision:0});
  expect(botConfiguration(base)).toEqual({enabled:true,generation});
  expect(hosts.map(host=>host.generation)).toEqual([generation]);
  expect(pause).not.toHaveBeenCalled();
  expect(fs.existsSync(old)).toBe(false);
  expect(fs.readFileSync(current,"utf8")).toBe("new");
});

it("clears the UUID journal while preserving its task records and files outside that journal", async () => {
  const generation = seedGeneration();
  const legacy = path.join(base, "conversation.jsonl");
  const journal = botSessionFile(base, generation);
  fs.writeFileSync(legacy, "obsolete journal");
  fs.writeFileSync(journal, "current dialogue");
  const ledger = botTaskFile(base, generation);
  fs.mkdirSync(path.dirname(ledger));
  fs.writeFileSync(ledger, "[]");
  mount();
  const previous = await availability();
  expect(previous.generation).toBe(generation);
  await configure(previous, true, true);
  const current = await availability();
  expect(current.generation).not.toBe(generation);
  expect(botConfiguration(base)).toEqual({ enabled: true, generation: current.generation });
  expect(fs.existsSync(journal)).toBe(false);
  expect(fs.readFileSync(legacy, "utf8")).toBe("obsolete journal");
  expect(fs.readFileSync(ledger, "utf8")).toBe("[]");
});

it("keeps an obsolete control file intact without activating its conversation", async () => {
  const control = path.join(base, "control.json");
  const contents = JSON.stringify({ enabled: true, generation: "initial", initialJournalId: randomUUID() });
  fs.writeFileSync(control, contents);
  vi.spyOn(console, "error").mockImplementation(() => {});
  expect(mount().hosts).toHaveLength(0);
  await expect(availability()).rejects.toThrow("control.json");
  expect(fs.readFileSync(control, "utf8")).toBe(contents);
});

it.skipIf(process.platform==="win32")("holds recovery pending if the input database was redirected into the new journal",async()=>{
  const generation=randomUUID(),previous=randomUUID();
  const current=botSessionFile(base,generation);fs.writeFileSync(current,"new dialogue");
  const database = path.join(base, "inputs.sqlite");
  fs.symlinkSync(current, database);
  fs.writeFileSync(path.join(base,"control.json"),JSON.stringify({enabled:true,generation,purge:previous}));
  vi.spyOn(console,"error").mockImplementation(()=>{});
  mount();
  expect(await availability()).toEqual({enabled:false,generation,revision:0});
  await expect(configure(await availability(),true,false)).rejects.toThrow("重定向");
  expect(fs.readFileSync(current,"utf8")).toBe("new dialogue");
  fs.unlinkSync(database);
  await configure(await availability(),true,false);
  expect(await availability()).toEqual({enabled:true,generation,revision:0});
  expect(fs.readFileSync(current,"utf8")).toBe("new dialogue");
});

it("restricts management to the ordinary app main frame and rejects old settings and asynchronous replies",async()=>{
  const late=gate();const {hosts}=mount(undefined,async()=>{await late.promise;return "old response";});
  const first=await availability();
  const bot=sender();hosts[0]!.registerBotWindow(bot.sender);
  for(const event of [bot,sender({url:"http://localhost:5173/#/mintbot"}),sender({subframe:true}),sender({url:"http://other.test/"})]){
    await expect(configure(first,false,false,event)).rejects.toThrow("EasyMint 设置");
  }
  const oldReply=call("view");
  await configure(first,false,false);
  const disabled=await availability();
  expect(disabled).toEqual({enabled:false,generation:first.generation,revision:first.revision+1});
  await expect(configure(first,true,false)).rejects.toThrow("状态已变化");
  await configure(disabled,true,false);
  late.release();
  await expect(oldReply).rejects.toThrow("启用周期");
  expect(await availability()).toEqual({enabled:true,generation:first.generation,revision:first.revision+2});
});

it("admits role edits in desktop settings and the active registered Bot window only", async () => {
  const bot = sender({url:"http://localhost:5173/#/mintbot"});
  registerBotHost(base, host => {
    host.registerBotWindow(bot.sender);
    host.handle("mintbot:save-role-settings", () => "saved");
    return { pause: async () => {}, resume: () => {} };
  });
  const save = (event: Electron.IpcMainInvokeEvent) => call("save-role-settings", {}, event);
  await expect(save(sender())).resolves.toBe("saved");
  await expect(save(bot)).resolves.toBe("saved");
  for (const event of [sender({url:"http://localhost:5173/#/mintbot"}), sender({subframe:true}), sender({url:"http://other.test"})]) {
    await expect(save(event)).rejects.toThrow("EasyMint 设置");
  }
  await configure(await availability(), false, false);
  await expect(save(bot)).rejects.toThrow("EasyMint 设置");
  await expect(save(sender())).resolves.toBe("saved");
});


it("allows both settings surfaces to edit MiBo but only permits explicit history clearing from its chat", async () => {
  const bot = sender({url:"http://localhost:5173/#/mintbot"});
  registerBotHost(base,host=>{
    host.registerBotWindow(bot.sender);
    host.handle("mintbot:save-profile",()=>"saved");
    return {pause:async()=>{},resume:()=>{}};
  });
  for (const event of [sender(),bot]) await expect(call("save-profile",{},event)).resolves.toBe("saved");
  for (const event of [sender({url:"https://elsewhere.test/"}),sender({subframe:true})])
    await expect(call("save-profile",{},event)).rejects.toThrow("EasyMint 设置");
  const old = await availability();
  await expect(configure(old,false,false,bot)).rejects.toThrow("EasyMint 设置");
  await configure(old,true,true,bot);
  expect((await availability()).generation).not.toBe(old.generation);
});
