import { purgeMintBotHistoryArchive } from "./mintbot-history-archive";
import { purgeMintBotVolumes } from "./mintbot-volumes";
import { clearVoiceHistory } from "./mintbot-voice-history";
import {app,BrowserWindow, ipcMain} from "electron";
import {randomUUID} from "node:crypto";
import {lstatSync,rmSync} from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {z} from "zod";
import {botConfiguration,botSessionFile,type BotConfiguration} from "./mintbot-generation";
import {atomicWrite} from "./native-config-storage";
import {MintBotInputs} from "./mintbot-inputs";

type Handler = (event:Electron.IpcMainInvokeEvent,...args:any[])=>unknown;
export interface BotHost {
  base:string;
  generation:string;
  active():boolean;
  cycle():number;
  registerBotWindow(contents:Electron.WebContents):void;
  waitEnabled(signal:AbortSignal):Promise<void>;
  handle(channel:string,callback:Handler):void;
}
interface Runtime {pause(retire:boolean):Promise<void>; resume():void}

function settingsWindow(event:Electron.IpcMainInvokeEvent,botWindows:WeakSet<Electron.WebContents>, allowBot = false) {
  const window=BrowserWindow.fromWebContents(event.sender);
  const frame=event.senderFrame;
  const deny=()=>{throw new Error("请在 EasyMint 设置中操作。");};
  if (!window || window.isDestroyed() || !frame || frame!==event.sender.mainFrame) return deny();
  try {
    const url=new URL(frame.url);
    const trusted = url.protocol==="file:" && path.relative(path.resolve(__dirname,"../../renderer/dist/index.html"),fileURLToPath(url))==="" ||
      !app.isPackaged && url.origin==="http://localhost:5173" && url.pathname==="/";
    if (trusted && (botWindows.has(event.sender) ? allowBot && url.hash === "#/mintbot" : !url.hash.startsWith("#/mintbot"))) return;
  } catch { /* Ignore invalid renderer URLs. */ }
  deny();
}

/** Each generation captures its own journals and callbacks; a retired worker cannot target a new chat. */
export interface BotHostTransport {
  handle(channel: string, callback: Handler): void;
  changed(): void;
}

export function registerBotHost(base:string,create:(host:BotHost)=>Runtime,transport?:BotHostTransport) {
  const register = transport ? transport.handle.bind(transport) : ipcMain.handle.bind(ipcMain);
  const authorize = (event:Electron.IpcMainInvokeEvent, windows:WeakSet<Electron.WebContents>, allow = false) => {
    if (!transport) settingsWindow(event, windows, allow);
  };
  let state: BotConfiguration;
  try {
    const saved = botConfiguration(base);
    state = saved ?? { enabled: true, generation: randomUUID() };
    if (!saved) atomicWrite(path.join(base, "control.json"), JSON.stringify(state));
  }
  catch (error) {
    // A damaged optional Bot configuration must never activate a retired chat or abort EM startup.
    console.error("[mintbot] 无法读取 control.json，保留原始记录",error);
    register("mintbot:availability",() => {throw new Error("MintBot 无法读取本机启用状态。请核对 mintbot/control.json 后重启 EasyMint。");});
    return;
  }
  let cycle=0,changing=false;
  let routes=new Map<string,Handler>();
  const registered=new Set<string>(),waiting=new Set<()=>void>(),botWindows=new WeakSet<Electron.WebContents>();
  const save=(next:BotConfiguration)=>{atomicWrite(path.join(base,"control.json"),JSON.stringify(next));state=next;};
  const cleanup=()=>{
    if (!state.purge)return;
    if (state.purge === state.generation) throw new Error("聊天清理记录无效。");
    if (!lstatSync(base).isDirectory()) throw new Error("聊天目录已被重定向或替换，保留原件。");
    const db=lstatSync(path.join(base,"inputs.sqlite"),{throwIfNoEntry:false});
    if(db && !db.isFile())throw new Error("聊天输入库已被重定向或替换，保留原件。");
    new MintBotInputs(base,state.purge).clearHistory();
    clearVoiceHistory(base,state.purge);
    purgeMintBotHistoryArchive(base,state.purge);
    purgeMintBotVolumes(base,state.purge);
    rmSync(botSessionFile(base, state.purge), { force: true });
    const { purge: _completed, ...configuration } = state;
    save(configuration);
  };
  // A failed purge stays isolated. Settings can retry after permissions/disk space recover.
  try { cleanup(); } catch(error){console.error("[mintbot] 历史清理待重试",error);}
  function install(generation:string){
    const nextRoutes=new Map<string,Handler>();
    const active=()=>state.enabled && !state.purge && generation===state.generation && !changing;
    const runtime=create({base,generation,active,cycle:()=>cycle,registerBotWindow:contents=>{botWindows.add(contents);},
      async waitEnabled(signal) {
        while (!active()) {
          signal.throwIfAborted();
          if(generation!==state.generation)throw new Error("原对话已清空。");
          await new Promise<void>(resolve=>{
            const wake=()=>{signal.removeEventListener("abort",wake);waiting.delete(wake);resolve();};
            waiting.add(wake); signal.addEventListener("abort",wake,{once:true});
          });
        }
      },
      handle(channel,cb) {
        nextRoutes.set(channel,(e,...args)=>{
          if(channel==="mintbot:profile")return cb(e,...args);
          if(channel==="mintbot:persona-settings" || channel==="mintbot:save-persona-settings" || channel==="mintbot:role-settings" || channel==="mintbot:save-role-settings"){
            authorize(e,botWindows,active());
            return cb(e,...args);
          }
          if(!active())throw new Error("MintBot 已停用或正在切换对话。");
          if(channel==="mintbot:preview-persona" || channel==="mintbot:models" || channel==="mintbot:save-profile" || channel==="mintbot:save-appearance") authorize(e,botWindows,true);
          const admitted=cycle;
          const result=cb(e,...args);
          if(result && typeof (result as {then?:unknown}).then==="function")return Promise.resolve(result).then(value=>{
            if(!active() || admitted!==cycle)throw new Error("该请求所属的 MintBot 启用周期已结束。");
            return value;
          });
          return result;
        });
      },
    });
    for(const channel of nextRoutes.keys()){
      if(registered.has(channel))continue;
      register(channel,(e,...args)=>{
        const route=routes.get(channel);
        if(!route)throw new Error("当前 MintBot 对话不提供此操作。");
        return route(e,...args);
      });
      registered.add(channel);
    }
    routes=nextRoutes;
    return {generation,runtime,released:false};
  }
  let owner=install(state.generation);
  const makeCurrent=()=>{if(owner.generation!==state.generation)owner=install(state.generation);};
  const available=()=>state.enabled && !state.purge && !changing && owner.generation===state.generation;
  async function finishPurge(){
    if(!state.purge)return;
    if(owner.generation!==state.generation && !owner.released){
      await owner.runtime.pause(true);
      owner.released=true;
    }
    cleanup();
    makeCurrent();
  }
  function announce(){
    if (transport) { transport.changed(); return; }
    for (const win of BrowserWindow.getAllWindows()) if(!win.isDestroyed())win.webContents.send("mintbot:changed");
  }
  register("mintbot:availability",()=>({enabled:available(),generation:state.generation,revision:cycle}));
  register("mintbot:configure", async(event,raw:unknown)=>{
    const input=z.object({enabled:z.boolean(),clear:z.boolean(),generation:z.string(),revision:z.number().int().nonnegative()}).strict().parse(raw);
    authorize(event,botWindows,available() && input.clear && input.enabled);
    if(changing || input.generation!==state.generation || input.revision!==cycle)throw new Error("MintBot 状态已变化，请刷新设置。");
    changing=true;
    try {
      await finishPurge();
      makeCurrent();
      if(!input.clear && input.enabled===state.enabled)return;
      save({ ...state, enabled: input.enabled, generation: input.clear ? randomUUID() : state.generation,
        purge: input.clear ? state.generation : undefined });
      cycle++;
      for(const wake of [...waiting])wake();
      announce();
      if(input.clear)await finishPurge();
      else await owner.runtime.pause(false);
    } finally {
      changing=false;
      for(const wake of [...waiting])wake();
      if(available())owner.runtime.resume();
      announce();
    }
  });
  return { async close() {
    changing = true;
    for (const wake of [...waiting]) wake();
    await owner.runtime.pause(true);
  }};
}
