import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {expect,it,vi} from "vitest";
import {registerMiBoWorkspace} from "./mibo-workspace";
import {defaultChatAvatar} from "../../shared/mibo-chat-avatar";
const capture=vi.hoisted(()=>({handlers:new Map<string,(event:unknown,raw?:unknown)=>unknown>(),windows:[] as unknown[]}));
vi.mock("electron",()=>({app:{isPackaged:false,getPath:()=>os.tmpdir()},
  ipcMain:{handle:(key:string,f:(event:unknown,raw?:unknown)=>unknown)=>capture.handlers.set(key,f)},
  BrowserWindow:{getAllWindows:()=>capture.windows}}));
import {Store} from "./store";
import {registerMiBoChatAvatar} from "./mibo-chat-avatar";

it("writes only local appearance, reads old settings as maid, and restores independent selection across relaunches",()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"em-avatar-test-"));
  const frame={url:"http://localhost:9000/"},sender={mainFrame:frame,send:vi.fn(),isDestroyed:()=>false};
  const event={sender,senderFrame:frame};
  registerMiBoWorkspace(sender as unknown as Electron.WebContents);
  const outsider={...sender,send:vi.fn()};
  capture.windows=[{isDestroyed:()=>false,webContents:sender},{isDestroyed:()=>false,webContents:outsider}];
  try{
    const store=new Store(dir);
    const file=path.join(dir,"em-settings.json");
    fs.writeFileSync(file,JSON.stringify({appearance:{miboDesktopCompanion:{enabled:false,style:"energy"}},unrelated:"untouched"}));
    registerMiBoChatAvatar(store,frame.url);
    const get=capture.handlers.get("mintbot:chat-avatar-get")!,edit=capture.handlers.get("mintbot:chat-avatar-edit")!;
    expect(get(event)).toEqual(defaultChatAvatar);
    expect(()=>edit({...event,sender:outsider},{kind:"follow",enabled:true})).toThrow("Inactive MiBo workspace");
    expect(()=>edit(event,{kind:"upload",image:"https://elsewhere/example.png"})).toThrow();
    expect(()=>edit(event,{kind:"upload",image:"data:image/svg+xml;base64,AAAA"})).toThrow();
    expect(()=>edit(event,{kind:"select",selected:"custom"})).toThrow();
    expect(()=>edit(event,{kind:"select",selected:"maid",variant:"arbitrary-url"})).toThrow();
    expect(sender.send).not.toHaveBeenCalled();
    const image="data:image/webp;base64,UklGRg==";
    edit(event,{kind:"upload",image});edit(event,{kind:"follow",enabled:true});
    edit(event,{kind:"select",selected:"teacher",variant:"svg"});
    expect(new Store(dir).readMiBoChatAvatar()).toEqual({selected:"teacher",variant:"svg",custom:image,followAppearance:true});
    edit(event,{kind:"follow",enabled:false});
    expect(get(event)).toEqual({selected:"teacher",variant:"svg",custom:image,followAppearance:false});
    edit(event,{kind:"select",selected:"teacher"});
    expect(get(event)).toEqual({selected:"teacher",custom:image,followAppearance:false});
    edit(event,{kind:"select",selected:"custom"});
    expect(new Store(dir).readMiBoChatAvatar()).toEqual({selected:"custom",custom:image,followAppearance:false});
    expect(JSON.parse(fs.readFileSync(file,"utf8"))).toMatchObject({appearance:{miboDesktopCompanion:{style:"energy",enabled:false}},unrelated:"untouched"});
    edit(event,{kind:"follow",enabled:true});
    edit(event,{kind:"follow-variant",variant:"svg"});
    expect(new Store(dir).readMiBoChatAvatar()).toMatchObject({selected:"custom",custom:image,followVariant:"svg",followAppearance:true});
    expect(()=>edit(event,{kind:"follow-variant",variant:"3d"})).toThrow();
    expect(outsider.send).not.toHaveBeenCalled();
    expect(sender.send).toHaveBeenLastCalledWith("mintbot:chat-avatar-changed",get(event));
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
