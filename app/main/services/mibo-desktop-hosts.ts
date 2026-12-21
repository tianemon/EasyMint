import path from "node:path";
import {z} from "zod";
import {miBoLocalTarget,miBoRemoteTarget,type MiBoDesktopSettings} from "./mibo-desktop-settings";
import {atomicWrite,lockConfigDirectory,readText} from "./native-config-storage";

const remote=miBoRemoteTarget.extend({sshId:z.uuid().optional()});
const revision=z.object({local:miBoLocalTarget.optional(),remotes:z.array(remote)}).strict();
type Active=MiBoDesktopSettings["target"];

// mibo-desktop.json deliberately remains the single active target for older clients.
// This file preserves only inactive configuration and can be rebuilt from that one
// known active entry, never from deployment hints or server history.
export function miBoDesktopHosts(home:string){
  const file=path.join(home,"mibo-desktop-hosts.json");
  function read(){
    const raw=readText(file);
    return raw===null?{remotes:[]} as z.output<typeof revision>:revision.parse(JSON.parse(raw));
  }
  function include(data:ReturnType<typeof read>,target:Active){
    if(target?.mode==="local")data.local=target;
    if(target?.mode==="remote"){
      const index=data.remotes.findIndex(row=>row.instanceId===target.instanceId);
      if(index<0)data.remotes.push(target);
      else data.remotes[index]={...target,sshId:data.remotes[index]?.sshId};
    }
  }
  function withTarget(active:Active){const data=read();include(data,active);return data;}
  function next(preceding:Active,target:Active,forget?:string){
    if(preceding===target&&!forget)return;
    const unlock=lockConfigDirectory(home);
    try{
      const data=withTarget(preceding);
      include(data,target);
      if(forget)data.remotes=data.remotes.filter(row=>row.instanceId!==forget);
      atomicWrite(file,JSON.stringify(data));
    }finally{unlock();}
  }
  function bind(instanceId:string,sshId:string,active:Active){
    const unlock=lockConfigDirectory(home);
    try{
      const data=withTarget(active),target=data.remotes.find(row=>row.instanceId===instanceId);
      if(!target)throw new Error("MiBo 必须先完成配对，才能关联 SSH 连接。");
      target.sshId=sshId;
      atomicWrite(file,JSON.stringify(data));
    }finally{unlock();}
  }
  return {withTarget,next,bind};
}
