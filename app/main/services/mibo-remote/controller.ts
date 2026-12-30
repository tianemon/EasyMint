import { existsSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { IncomingMessage } from "node:http";
import type { MiBoRemoteAccess, MiBoConnection } from "../../../shared/mibo-runtime";
import { listenMiBoGuardEdge } from "../mibo-guard-edge";
import { miBoFingerprint, rpcRequest } from "../mibo-link";
import { miBoLanTls } from "../mibo-lan";
import { RemoteProfiles, makeConfig, selectRelays } from "./profiles";
import { launchTunnel, type Tunnel } from "./transport";

type Edge = Awaited<ReturnType<typeof listenMiBoGuardEdge>>;
type Phase = MiBoRemoteAccess["state"];
export function phoneRoute(req:Pick<IncomingMessage,"method"|"url">,ws:boolean){
  const path=req.url??"";
  if(ws)return req.method==="GET" && (path==="/notifications" || /^\/events(?:\?after=\d+)?$/.test(path));
  if(req.method==="GET")return path==="/status" || /^\/files\/[0-9a-f-]{36}$/i.test(path);
  return req.method==="POST" && ["/chat","/config","/host-recovery/status","/host-recovery/restart","/remote-access/profile"].includes(path);
}
export function hasRemote(home:string) {
  const name=join(home,"mibo-links.sqlite");
  if(!existsSync(name))return false;
  let db:DatabaseSync|undefined;
  try{
    db=new DatabaseSync(name,{readOnly:true});
    return !!db.prepare("SELECT 1 FROM remote_config JOIN instance ON instance.id=remote_config.instance WHERE enabled=1").get();
  }catch{return false;}finally{db?.close();}
}

export async function freeNodes(){
  const response=await fetch("https://info.qtet.cn/uptime/api/status-page/easytier",
    {redirect:"error",signal:AbortSignal.timeout(8000)});
  if(!response.ok)throw Error("节点目录暂不可用");
  const peers=selectRelays(await response.json());
  if(!peers.length)throw Error("暂时没有可用的免费中继");
  return peers;
}

export class RemoteAccess {
  private link?:MiBoConnection;
  private privatePort?:number;
  private db?:DatabaseSync;
  private profiles?:RemoteProfiles;
  private generation=0;
  private edge?:Edge;
  private slots=new Map<string,Tunnel>();
  private failed=new Map<string,number>();
  private timer?:ReturnType<typeof setInterval>;
  private remoteSockets=new Set<IncomingMessage["socket"]>();
  private state:Phase="off";
  private enabled=false;
  private changing=false;
  constructor(private home:string,private binary:string,private changed:()=>void,
              private nodes=freeNodes,private spawn=launchTunnel){}
  get snapshot():MiBoRemoteAccess {
    const revision=this.enabled ? this.profiles?.settings()?.config.revision : undefined;
    const pendingDevices=revision && this.link ? this.profiles?.pendingDevices(this.link.deviceId,revision) : undefined;
    return {enabled:this.enabled,state:this.state,...(pendingDevices?.length?{pendingDevices}:{})};
  }
  private phase(value:Phase){
    if(value===this.state)return;
    this.state=value;
    this.changed();
  }
  attach(link:MiBoConnection,privatePort?:number){
    if(this.link===link)return;
    this.close();
    this.link=link;this.privatePort=privatePort;
    try{
      this.db=new DatabaseSync(join(this.home,"mibo-links.sqlite"),{readOnly:true});
      this.profiles=new RemoteProfiles(this.db,link.instanceId);
      this.enabled=!!this.profiles.settings()?.enabled;
      if(this.enabled)void this.start(false).catch(()=>{});
    }catch{this.close();}
  }
  private stop(){
    ++this.generation;
    clearInterval(this.timer);
    for(const t of this.slots.values())t.stop();
    this.slots.clear();this.failed.clear();
    for(const s of this.remoteSockets)s.destroy();
    this.remoteSockets.clear();
    const edge=this.edge;this.edge=undefined;
    return edge?.close();
  }
  close(){
    this.link=undefined;this.profiles=undefined;
    void this.stop()?.catch(()=>{});
    this.db?.close();this.db=undefined;
    this.state="off";this.enabled=false;
  }
  async set(id:string,enabled:boolean){
    if(!this.link || this.link.instanceId!==id || this.changing)throw Error("请刷新当前 MiBo 主机。");
    const current=this.link;
    this.changing=true;
    try{
      if(enabled)return await this.start(true);
      const stopping=this.stop();
      try{
        await Promise.all([stopping,rpcRequest(current.url,"/remote-access/control",current.credential,
          {instanceId:id,enabled:false},current.certificate,5000,undefined,this.privatePort)]);
      }catch(error){
        if(this.link===current)this.phase("unavailable");
        throw error;
      }
      if(this.link!==current)return;
      this.enabled=false;
      this.phase("off");
    }finally{this.changing=false;}
  }
  private async start(refresh:boolean){
    const target=this.link,profiles=this.profiles;
    if(!target||!profiles)throw Error("本机 MiBo 尚未就绪。");
    const old=profiles.settings()?.config;
    const cleanup=this.stop(),run=this.generation;
    const current=()=>this.link===target&&run===this.generation;
    this.phase("connecting");
    try{
      await cleanup;
      if(!current())return;
      if(!existsSync(this.binary))throw Error("当前安装缺少 EasyTier 组件。");
      if(!target.certificate || !target.url.startsWith("https://"))throw Error("请先开启局域网接入并连接手机。");
      const peers=!refresh && old ? old.peers : await this.nodes().catch(e=>{
        if(old)return old.peers;
        throw e;
      });
      if(!current())return;
      const tls=await miBoLanTls(join(this.home,"mintbot"),"127.0.0.1");
      if(!current())return;
      const fingerprint=miBoFingerprint(tls.certificate);
      if(old && old.fingerprint!==fingerprint && profiles.settings()?.enabled)throw Error("远程证书已变化，请先关闭远程访问并检查本机证书。");
      const upstream=new URL(target.url);
      const edge=await listenMiBoGuardEdge("127.0.0.1",old?.port??0,tls.cert,tls.key,{
        separateGuard:false,localBridge:{host:this.privatePort?"127.0.0.1":upstream.hostname,certificate:target.certificate,
          accept:(request,upgrade)=>{
            if(!current()||!this.enabled||!phoneRoute(request,upgrade))return false;
            try{
              if(!profiles.authorized(request.headers.authorization))return false;
            }catch{return false;}
            if(upgrade && request.url?.startsWith("/events")){
              const socket=request.socket;
              this.remoteSockets.add(socket);
              socket.once("close",()=>this.remoteSockets.delete(socket));
            }
            return true;
          }}
      });
      if(!current()){await edge.close();return;}
      this.edge=edge;
      edge.setWorker(this.privatePort??Number(upstream.port||443));
      const config=old && old.fingerprint===fingerprint && JSON.stringify(old.peers)===JSON.stringify(peers)?old:makeConfig(edge.port,fingerprint,peers);
      if(refresh)await rpcRequest(target.url,"/remote-access/control",target.credential,
        {enabled:true,instanceId:target.instanceId,config},target.certificate,5000,undefined,this.privatePort);
      if(!current())return;
      this.enabled=true;
      const began=Date.now();
      const tick=()=>{
        if(!current())return;
        try{
          const slots=profiles.phones();
          for(const [id,t] of this.slots)if(!slots.some(s=>s.device===id)){
            t.stop();this.slots.delete(id);this.failed.delete(id);
          }
          for(const slot of slots){
            const id=slot.device;
            if(this.slots.has(id)||(this.failed.get(id)??0)>Date.now())continue;
            this.slots.set(id,this.spawn(this.binary,slot,config,()=>{
              if(!current())return;
              this.slots.delete(id);this.failed.set(id,Date.now()+5000);this.phase("unavailable");
            }));
          }
          this.phase(this.remoteSockets.size?"active":!slots.some(s=>s.ack===config.revision)?"waiting":
            slots.some(s=>s.ack===config.revision && this.slots.get(s.device)?.ready)?"ready":
            this.failed.size||Date.now()-began>20000?"unavailable":"connecting");
        }catch{this.phase("unavailable");}
      };
      tick();this.timer=setInterval(tick,2000);this.timer.unref();
    }catch(e){
      if(!current())return;
      await this.stop();
      if(this.link===target)this.phase("unavailable");
      throw e;
    }
  }
}
