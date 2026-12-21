import {randomUUID} from "node:crypto";
import {type IncomingMessage,type ServerResponse} from "node:http";
import path from "node:path";
import {z} from "zod";
import {miBoBundleInstanceHeader,miBoBundleOfferHeader,miBoBundledRelease,miBoHostUpdateQuery,miBoHostRecoveryStatusPath,miBoHostRecoveryRestartPath} from "../../shared/mibo-host-update";
import {miboWorkerReadyMs,miboWorkerStopMs} from "../../shared/mibo-host-update";
import {MiBoUpdateFault} from "./mibo-update-audit";
import {assertMiBoBundleUpload,cleanInterruptedMiBoUpdateFiles,MiBoBundleReceiveError,updateFolder,withUploadedMiBoBundle} from "./mibo-bundle-update";
import {generationPath,MiBoUpdateTransaction} from "./mibo-supervised-update";
import {listenMiBoUpdateEvents,pairedUpdatePeer,pairedManagementPeer,updatePeerFrom,updateDeviceActor} from "./mibo-update-events";
import {guardBootstrap,runtimeReply,runtimeStatus,type RuntimeStatus} from "./mibo-split-control";
import {miBoGuardVersion,miBoGuardIpcCompatibility} from "./mibo-version";
import {installedComponents,canRunMiBoWorker} from "./mibo-guard-control";

const response=(res:ServerResponse,status:number,value:object)=>res.writeHead(status,{"content-type":"application/json","cache-control":"no-store"}).end(JSON.stringify(value));
async function json(req:IncomingMessage){
  let bytes=0;const chunks:Buffer[]=[];
  for await(const item of req){bytes+=item.length;if(bytes>2_048)throw new MiBoUpdateFault("更新请求过长");chunks.push(item);}
  return JSON.parse(Buffer.concat(chunks).toString());
}
export async function runMiBoSplitGuard(root:string,cert?:string,key?:string){
  const config=guardBootstrap.parse(JSON.parse(process.env.EASYMINT_MIBO_SPLIT_BOOT??"null"));
  // The parent owns the instance launcher lock and admits exactly one such child.
  // A dead child cannot delay authorized recreation with a second stale lock.
  const folder=updateFolder(root);
  let status:RuntimeStatus={type:"mibo-runtime/status",workerState:"starting"};
  let events:Awaited<ReturnType<typeof listenMiBoUpdateEvents>>;
  const changed=()=>events?.changed();
  // Business authorization is checked against the actual read-only pairing registry,
  // never a client-supplied device name, platform, path or forwarded role.
  const actor=(deviceId:string,instanceId:string)=>updateDeviceActor(root,instanceId,deviceId);
  const paired=(device:string,instance:string)=>instance===status.instanceId&&!!actor(device,instance);
  function call<T extends {updateId:string;type:string}>(message:T,timeout=miboWorkerReadyMs+miboWorkerStopMs+5_000){
    return new Promise<void>((resolve,reject)=>{
      const finish=(ok:boolean)=>{clearTimeout(timer);process.off("message",reading);if(ok)resolve();else reject(new MiBoUpdateFault("主机未确认新版本，已保留原版本"));};
      const timer=setTimeout(()=>finish(false),timeout);
      function reading(raw:unknown){const result=runtimeReply.safeParse(raw);if(result.success&&result.data.updateId===message.updateId)finish(result.data.ok);}
      process.on("message",reading);
      if(!process.connected||!process.send)finish(false);else process.send(message,e=>{if(e)finish(false);});
    });
  }
  const env={...process.env};
  if(config.bootstrap&&process.versions.electron&&config.baseResources)
    env.EASYMINT_MIBO_NPM_CLI=process.platform==="win32"?path.join(config.baseResources,"windows-runtime","node","node_modules","npm","bin","npm-cli.js"):path.join(config.baseResources,"mibo-npm","bin","npm-cli.js");
  const transaction=new MiBoUpdateTransaction(folder,config.baseVersion,env,
    ()=>status.workerState==="ready"&&status.instanceId&&status.version?{instanceId:status.instanceId,version:status.version}:undefined,
    paired,async(ref,deviceId,instanceId,commit,_rollback,upgrade)=>{
      const release=installedComponents(generationPath(transaction.generations,ref));
      if((upgrade.worker&&!canRunMiBoWorker(miBoGuardIpcCompatibility,release.workerIpc)) || (upgrade.guard&&!canRunMiBoWorker(release.guardWorkerIpc,upgrade.worker?release.workerIpc:status.ipc??0)))
        throw new MiBoUpdateFault("新版本不兼容，未更换运行版本");
      const parameters={instanceId,deviceId,updateId:upgrade.updateId,candidate:ref};
      if(upgrade.worker){
        await call({type:"mibo-runtime/replace-worker",...parameters});
        try{commit();process.send?.({type:"mibo-runtime/worker-committed",updateId:upgrade.updateId},()=>{});}catch(error){
          // A candidate without a durable commit must not appear healthy.
          await call({type:"mibo-runtime/stop-candidate",updateId:upgrade.updateId,version:ref.version}).catch(()=>{});
          throw error;
        }
      }
      if(upgrade.guard){
        await call({type:"mibo-runtime/select-guard",...parameters,version:upgrade.guard,workerChanged:upgrade.worker},8000);
        return "handoff"; // The replacement signer/guard publishes the final result after READY.
      }
    },undefined,undefined,actor,changed,{version:miBoGuardVersion,transition:undefined,splitPending:config.pendingUpdateId,split:true});
  let receiving=false,restartingWorker=false;
  const canRestart=()=>!receiving&&!restartingWorker&&!transaction.busy&&
    (status.workerState==="stopped"||status.workerState==="failed");
  async function recover(req:IncomingMessage,res:ServerResponse,restart:boolean){
    const {instanceId}=z.object({instanceId:z.uuid()}).strict().parse(await json(req));
    if(status.instanceId&&instanceId!==status.instanceId)return response(res,409,{error:"MiBo 主机已切换"});
    const authorization=req.headers.authorization;
    if(req.headers.origin!==undefined||typeof authorization!=="string"||!authorization.startsWith("Bearer ")||authorization.length>512)
      return response(res,403,{error:"需要已配对客户端的管理权限"});
    const credential=authorization.slice(7);
    const owner=pairedManagementPeer(root,instanceId,credential);
    if(!owner)return response(res,403,{error:"设备配对已失效"});
    if(!restart)return response(res,200,{result:{instanceId,workerState:status.workerState,canRestart:canRestart()}});
    if(!canRestart())return response(res,409,{error:"MiBo 正在运行或已有主机操作进行中"});
    restartingWorker=true;
    try{
      await call({type:"mibo-runtime/worker-restart",updateId:randomUUID(),instanceId,deviceId:owner.device});
      if(status.workerState!=="ready"||status.instanceId!==instanceId||pairedManagementPeer(root,instanceId,credential)?.device!==owner.device)
        return response(res,409,{error:"未确认原 MiBo 服务恢复"});
      return response(res,200,{result:true});
    }catch{return response(res,409,{error:status.workerState==="failed"
      ?"MiBo 服务未能启动，请重新检查主机状态":"未确认 MiBo 服务启动结果，请刷新状态"});}
    finally{restartingWorker=false;changed();}
  }
  async function handle(req:IncomingMessage,res:ServerResponse){
    if(req.method!=="POST"&&req.method!=="PUT")return response(res,404,{error:"不存在的操作"});
    const upload=req.method==="PUT"&&req.url==="/host-update/bundle",query=req.method==="POST"&&req.url==="/host-update/status";
    const recovery=req.method==="POST"&&(req.url===miBoHostRecoveryStatusPath||req.url===miBoHostRecoveryRestartPath);
    if(!upload&&!query&&!recovery)return response(res,404,{error:"不存在的操作"});
    // This web listener is private loopback; public TLS and allowed proxy trust
    // remain at the launcher ingress. The crossed-proof and origin rules are unchanged.
    if(!cert&&["forwarded","x-forwarded-for","x-forwarded-proto"].some(name=>req.headers[name]!==undefined)&&
      !(process.env.EASYMINT_MIBO_MOBILE_TRUST_TLS_PROXY==="1"&&req.headers["x-forwarded-proto"]==="https"))
      return response(res,403,{error:"主机更新需要可信连接"});
    if(recovery)return recover(req,res,req.url===miBoHostRecoveryRestartPath);
    if(restartingWorker)return response(res,409,{error:"正在恢复 MiBo 服务"});
    const raw=query?miBoHostUpdateQuery.parse(await json(req)):undefined;
    const instanceId=raw?.instanceId??req.headers[miBoBundleInstanceHeader];
    if(typeof instanceId!=="string"||status.instanceId&&instanceId!==status.instanceId)
      return response(res,409,{error:"MiBo 主机已切换"});
    const peer=updatePeerFrom(req,instanceId),owner=peer&&pairedUpdatePeer(root,peer);
    if(!peer||!owner)return response(res,403,{error:"设备配对已失效或设备凭据不匹配"});
    const authorized=()=>pairedUpdatePeer(root,peer)?.device===owner.device;
    if(status.workerState!=="ready"){
      // The updater stays readable while the business listener is stopped.
      // Package offers, receipt allocation and uploads still require a ready worker.
      if(raw&&!raw.bundle)return response(res,200,{result:transaction.snapshot(instanceId,raw.progress===true,raw.components===true)});
      return response(res,409,{error:"MiBo 主机未就绪"});
    }
    if(raw)return response(res,200,{result:await transaction.handle(owner.device,instanceId,raw.bundle,undefined,raw.progress,raw.components)});
    const header=req.headers[miBoBundleOfferHeader];
    if(typeof header!=="string" || header.length>1024 || !/^[A-Za-z0-9_-]+$/u.test(header))throw new MiBoUpdateFault("缺少随包版本清单");
    const bundle=miBoBundledRelease.parse(JSON.parse(Buffer.from(header,"base64url").toString("utf8")));
    assertMiBoBundleUpload(req,bundle);
    if(receiving)return response(res,409,{error:"正在接收另一个更新包"});
    receiving=true;
    let assigned:string|undefined,lastReport=0;
    try{
      assigned=(await transaction.reserve(owner.device,instanceId,bundle)).updateId;
      if(!assigned)return response(res,409,{error:"已有更新正在进行"});
      const result=await withUploadedMiBoBundle(folder,req,bundle,assigned,authorized,count=>{
        if(!assigned||Date.now()-lastReport<180)return;
        transaction.receiveBytes(owner.device,instanceId,assigned,count);lastReport=Date.now();
      },id=>transaction.handle(owner.device,instanceId,bundle,id));
      return response(res,200,{result});
    }catch(error){
      if(assigned)transaction.receiveFailed(owner.device,instanceId,assigned,error instanceof MiBoBundleReceiveError?error.reason:"storage");
      throw error;
    }finally{receiving=false;}
  }
  const onMessage=(raw:unknown)=>{
    const state=runtimeStatus.safeParse(raw);
    if(state.success){status=state.data;changed();if(status.workerState==="failed"||status.workerState==="stopped")void transaction.interruptReceive();return;}
    const update=z.object({type:z.literal("mibo-runtime/guard-committed"),updateId:z.uuid(),retainPreviousWorker:z.boolean()}).safeParse(raw);
    if(update.success){transaction.finishSplitGuard(update.data.updateId,update.data.retainPreviousWorker);changed();}
    if(raw&&typeof raw==="object"&&"type" in raw&&raw.type==="mibo-guard/stop")finish();
  };
  let finish!:()=>void;
  const ended=new Promise<void>(resolve=>{finish=resolve;});
  process.on("message",onMessage);process.once("SIGTERM",finish);process.once("disconnect",finish);
  try{
    await cleanInterruptedMiBoUpdateFiles(folder);if(!config.pendingUpdateId)await transaction.prune();
    events=await listenMiBoUpdateEvents({root,businessHost:"127.0.0.1",proxy:false,tlsCert:cert,tlsKey:key,guardVersion:miBoGuardVersion,
      trustForwardedTls:process.env.EASYMINT_MIBO_MOBILE_TRUST_TLS_PROXY==="1",
      request:(req,res)=>{void handle(req,res).catch(e=>{if(!res.destroyed)response(res,400,{error:e instanceof MiBoUpdateFault||e instanceof MiBoBundleReceiveError?e.message:"MiBo 更新未能完成"});});},
      snapshot:instanceId=>({state:transaction.snapshot(instanceId),workerReady:status.workerState==="ready",workerState:status.workerState})});
    if(!events?.port||!process.connected)throw new Error("MiBo 更新入口不可用");
    process.send?.({type:"mibo-runtime/guard-ready",port:events.port,version:miBoGuardVersion});
    await ended;
  }finally{
    process.off("message",onMessage);process.off("SIGTERM",finish);process.off("disconnect",finish);
    try{await events?.close();await transaction.close();}finally{if(process.connected)process.disconnect?.();}
  }
}
