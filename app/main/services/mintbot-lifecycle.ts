import {app,BrowserWindow, ipcMain} from "electron";
import {randomUUID} from "node:crypto";
import {existsSync,lstatSync,rmSync} from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {z} from "zod";
import {botConfiguration,botDirectory,type BotConfiguration} from "./mintbot-generation";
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
export function registerBotHost(base:string,create:(host:BotHost)=>Runtime) {
  let state: BotConfiguration;
  try {
    state = botConfiguration(base);
    const control = path.join(base,"control.json");
    if (!existsSync(control) && !["conversation.jsonl","tasks.json","inputs.sqlite"].some(file => existsSync(path.join(base,file)))) {
      state = {enabled:true,generation:randomUUID()};
      atomicWrite(control,JSON.stringify(state));
    }
  }
  catch (error) {
    // A damaged optional Bot configuration must never activate a retired chat or abort EM startup.
    console.error("[mintbot] 无法读取 control.json，保留原始记录",error);
    ipcMain.handle("mintbot:availability",() => {throw new Error("MintBot 无法读取本机启用状态。请核对 mintbot/control.json 后重启 EasyMint。");});
    return;
  }
  let cycle=0,changing=false;
  let routes=new Map<string,Handler>();
  const registered=new Set<string>(),waiting=new Set<()=>void>(),botWindows=new WeakSet<Electron.WebContents>();
  const save=(next:BotConfiguration)=>{atomicWrite(path.join(base,"control.json"),JSON.stringify(next));state=next;};
  const directoryAt=(folder:string)=>{
    const entry=lstatSync(folder,{throwIfNoEntry:false});
    if(entry && !entry.isDirectory())throw new Error("聊天目录已被重定向或替换，保留原件。");
  };
  const cleanup=()=>{
    if (!state.purge)return;
    const old=botDirectory(base,state.purge);
    if (old===botDirectory(base,state.generation)) throw new Error("聊天清理记录无效。");
    directoryAt(base);
    if(state.purge!=="initial"){directoryAt(path.dirname(old));directoryAt(old);}
    const db=lstatSync(path.join(base,"inputs.sqlite"),{throwIfNoEntry:false});
    if(db && !db.isFile())throw new Error("聊天输入库已被重定向或替换，保留原件。");
    new MintBotInputs(base,state.purge).clearHistory();
    rmSync(path.join(old,"conversation.jsonl"),{force:true});
    save({enabled:state.enabled,generation:state.generation});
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
          if(channel==="mintbot:role-settings" || channel==="mintbot:save-role-settings"){
            settingsWindow(e,botWindows,active());
            return cb(e,...args);
          }
          if(!active())throw new Error("MintBot 已停用或正在切换对话。");
          if(channel==="mintbot:models" || channel==="mintbot:save-profile") settingsWindow(e,botWindows,true);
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
      ipcMain.handle(channel,(e,...args)=>{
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
    for (const win of BrowserWindow.getAllWindows()) if(!win.isDestroyed())win.webContents.send("mintbot:changed");
  }
  ipcMain.handle("mintbot:availability",()=>({enabled:available(),generation:state.generation,revision:cycle}));
  ipcMain.handle("mintbot:configure", async(event,raw:unknown)=>{
    const input=z.object({enabled:z.boolean(),clear:z.boolean(),generation:z.string(),revision:z.number().int().nonnegative()}).strict().parse(raw);
    settingsWindow(event,botWindows,available() && input.clear && input.enabled);
    if(changing || input.generation!==state.generation || input.revision!==cycle)throw new Error("MintBot 状态已变化，请刷新设置。");
    changing=true;
    try {
      await finishPurge();
      makeCurrent();
      if(!input.clear && input.enabled===state.enabled)return;
      save({enabled:input.enabled,generation:input.clear?randomUUID():state.generation,...(input.clear?{purge:state.generation}:{})});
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
}
