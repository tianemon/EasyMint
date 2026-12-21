import path from "node:path";
import {randomUUID} from "node:crypto";
import {z} from "zod";
import {easyMintSshAction,easyMintSshProfile,type EasyMintSshProfile,type EasyMintSshResult} from "../../shared/easymint-ssh";
import {atomicWrite,lockConfigDirectory,readText} from "./native-config-storage";
import {testMiBoSsh} from "./mibo-ssh";

const settings=z.object({enabled:z.boolean(),profiles:z.array(easyMintSshProfile)}).strict();

export function easyMintSshSettings(home:string){
  const file=path.join(home,"easymint-ssh.json");
  function read(){
    const raw=readText(file);
    return raw===null?{enabled:false,profiles:[] as EasyMintSshProfile[]}:settings.parse(JSON.parse(raw));
  }
  function enabled(){
    const state=read();
    if(!state.enabled)throw new Error("请先在 EasyMint 的 SSH 连接设置中启用 SSH。");
    return state;
  }
  function find(state:ReturnType<typeof read>,id:string){
    const row=state.profiles.find(profile=>profile.id===id);
    if(!row)throw new Error("找不到这个 SSH 连接。");
    return row;
  }
  async function execute(input:unknown):Promise<EasyMintSshResult>{
    const request=easyMintSshAction.parse(input);
    if(request.action==="list"){const state=read();return state.enabled?state:{enabled:false,profiles:[]};}
    if(request.action==="read")return {server:find(enabled(),request.id)};
    if(request.action==="test"){
      const {id:_id,label:_label,...server}=find(enabled(),request.id);
      return testMiBoSsh(server);
    }
    const release=lockConfigDirectory(home);
    try{
      if(request.action==="enable"){
        const next={...read(),enabled:request.enabled};
        atomicWrite(file,JSON.stringify(next));return next.enabled?next:{enabled:false,profiles:[]};
      }
      const state=enabled();
      if(request.action==="save"){
        if(request.id)find(state,request.id);
        const server={...request.server,id:request.id??randomUUID()};
        const index=state.profiles.findIndex(item=>item.id===server.id);
        if(index<0)state.profiles.push(server);else state.profiles[index]=server;
        atomicWrite(file,JSON.stringify(state));return {server};
      }
      find(state,request.id);
      const next={...state,profiles:state.profiles.filter(profile=>profile.id!==request.id)};
      atomicWrite(file,JSON.stringify(next));return next;
    }finally{release();}
  }
  return {execute,enabled,profile:(id:string)=>find(enabled(),id)};
}
