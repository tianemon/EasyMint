import path from "node:path";
import {setTimeout as delay} from "node:timers/promises";
import {z} from "zod";
import {miboProtocol,miBoDeviceAccess,miBoHostRuntime,type MiBoConnection} from "../../shared/mibo-runtime";
import {miBoHostUpdateEvents,miBoHostUpdateState,miBoUpdateVersion} from "../../shared/mibo-host-update";
import type {MiBoDeployment} from "./mibo-deployment";
import {rpcRequest} from "./mibo-link";
import {currentLinuxMiBoVersion,deployMiBoBySsh} from "./mibo-ssh";
import {matchingLinuxReceipt,matchingMiBoDeploymentReceipt,newerMiBoRelease,readMiBoRelease} from "./mibo-host-update";

import {witnessDesktopMiBoGuard} from "./mibo-desktop-recovery";

const status=z.object({protocol:z.literal(miboProtocol),instanceId:z.uuid(),
  state:z.enum(["connected","needs-model"]),access:miBoDeviceAccess,hostRuntime:miBoHostRuntime.optional(),
  hostUpdateProtocol:z.number().optional(),hostUpdateProgress:z.number().optional(),hostUpdateComponents:z.number().optional(),
  hostGuardVersion:miBoUpdateVersion.optional(),hostUpdateTopology:z.number().optional(),hostRecoveryProtocol:z.number().optional(),hostUpgradeProbe:z.number().optional(),hostUpdateEvents:z.unknown().optional().transform(value=>miBoHostUpdateEvents.safeParse(value).data)});

// The settings IPC owns user confirmation. This executor takes an already paired
// target, never opens a second device session and never fetches conversations.
export async function applyMiBoHostUpdate(input:{
  target:MiBoConnection; receipt:MiBoDeployment; bundleDirectory:string; version:string;
  onStep?:(step:import("../../shared/mibo-runtime").MiBoUpdateStep)=>void;
  expectedInstanceId:string; preview?:boolean; bootstrapGuard?:string; refreshLauncher?:boolean; stillCurrent:()=>boolean; stillSelected?:()=>boolean;
}) {
  const {target,receipt,bundleDirectory,version,expectedInstanceId,preview=false,bootstrapGuard,refreshLauncher=false,stillCurrent,stillSelected=stillCurrent}=input;
  const archive=path.join(bundleDirectory,"mibo-deploy.tar.gz");
  const release=readMiBoRelease(path.join(bundleDirectory,"mibo-release.json"),archive);
  const assertCurrent=()=>{if(!stillCurrent() || target.instanceId!==expectedInstanceId)
    throw new Error("MiBo 主机已切换，取消更新。");};
  assertCurrent();
  if(!release || release.version!==version || bootstrapGuard&&release.guardVersion!==bootstrapGuard ||
     !(bootstrapGuard?matchingMiBoDeploymentReceipt:matchingLinuxReceipt)({state:"connected",mode:"remote",instanceId:target.instanceId,address:target.url},receipt))
    throw new Error("未找到与目标主机匹配的发布包和部署回执。");
  const probe=async()=>{
    const host=status.parse(await rpcRequest(target.url,"/status",target.credential,undefined,target.certificate,6000));
    if(host.instanceId!==expectedInstanceId || !host.access.manage || host.hostRuntime?.hosting==="easymint")
      throw new Error("无法确认目标主机身份或管理权。");
    return host;
  };
  const pairedUpdateState=async(components=false)=>{
    const snapshot=miBoHostUpdateState.parse(await rpcRequest(target.url,"/host-update/status",target.credential,
      {instanceId:expectedInstanceId,...(components?{components:true}:{})},target.certificate,6000,target.deviceCredential));
    if(snapshot.instanceId!==expectedInstanceId)throw new Error("MiBo 主机已切换，取消更新。");
    return snapshot;
  };
  const host=await probe(), reported=host.hostRuntime;
  if(refreshLauncher&&(host.hostUpdateTopology!==1||host.hostUpgradeProbe===1||reported?.hosting!=="standalone"||
     (receipt.server.platform==="windows"?reported.platform!=="win32":reported.platform!=="linux")))
    throw new Error("MiBo 启动器状态已变化，请重新检查主机。");
  if(bootstrapGuard&&!refreshLauncher&&(reported?.hosting!=="standalone"||(receipt.server.platform==="windows"?reported.platform!=="win32":reported.platform!=="linux")||
    host.hostUpdateProtocol!==undefined&&host.hostUpdateProtocol!==2||host.hostUpdateComponents===1||host.hostGuardVersion))
    throw new Error("MiBo 守护状态已变化，请重新检查主机。");
  const before=receipt.server.platform==="windows"?reported?.version:await currentLinuxMiBoVersion(receipt.server,expectedInstanceId);
  if(!before)throw new Error("无法确认当前 MiBo 版本。");
  const worker=reported?.version??before;
  // A legacy supervisor may already have replaced its worker in place. The SSH
  // process witness identifies the launcher; the paired worker identifies its own version.
  if((!bootstrapGuard||host.hostUpdateProtocol!==2)&&worker!==before ||
    (!newerMiBoRelease(version,worker,preview,reported?.independentVersion)&&!(bootstrapGuard&&version===worker)) ||
    bootstrapGuard&&before!==version&&!newerMiBoRelease(version,before,preview,reported?.independentVersion))
    throw new Error("无法确认主机仍需要更新。");
  if(bootstrapGuard&&host.hostUpdateProtocol===2){
    const snapshot=await pairedUpdateState();
    if(snapshot.current!==worker||snapshot.phase==="preparing"||snapshot.phase==="restarting")
      throw new Error("MiBo 正在更新或运行版本已变化，请重新检查主机。");
  }
  assertCurrent();
  if(receipt.server.platform==="windows")
    await deployMiBoBySsh({...receipt.server,url:target.url},version,archive,release.sha256,{instanceId:expectedInstanceId,currentVersion:worker});
  else await deployMiBoBySsh(receipt.server,version,archive,release.sha256,undefined,input.onStep);
  input.onStep?.("verifying");
  const after=receipt.server.platform==="windows"?version:await currentLinuxMiBoVersion(receipt.server,expectedInstanceId);
  if(after!==version) throw new Error("服务已重启，但运行版本不匹配。");
  // Do not mark success merely because the installer closed successfully.
  let targetBusinessConfirmed=false;
  for(let attempt=0;attempt<3;attempt++){
    targetBusinessConfirmed=false;
    try {
      const running=await probe();
      if(running.hostRuntime?.independentVersion&&running.hostRuntime.version===version){
        if(refreshLauncher&&(running.hostRecoveryProtocol!==1||running.hostUpgradeProbe!==1))continue;
        if(!bootstrapGuard)return {before,after,reportingConfirmed:true};
        // This is proof from the original authenticated business endpoint, not
        // the installer, the SSH version read, or the guard status channel.
        targetBusinessConfirmed=running.hostRuntime.hosting==="standalone"&&(host.state==="needs-model"||running.state==="connected");
        if(running.hostUpdateProtocol===2&&running.hostUpdateProgress===1&&running.hostUpdateComponents===1&&
          running.hostGuardVersion===bootstrapGuard){
          const snapshot=await pairedUpdateState(true);
          if(snapshot.current===version&&snapshot.guardVersion===bootstrapGuard&&running.hostUpdateEvents){
            if(await witnessDesktopMiBoGuard(target,running.hostUpdateEvents,version,bootstrapGuard,stillSelected)){
              if(!stillSelected())throw new Error("MiBo 主机已切换，取消确认。");
              return {before,after,reportingConfirmed:true};
            }
            // A full witness window already ran; don't restart it for each HTTP probe.
            break;
          }
        }
      }
    } catch { /* Backoff through restart. */ }
    if(attempt<2) await delay(500*(attempt+1));
  }
  if(!stillSelected())throw new Error("MiBo 主机已切换，取消确认");
  if(targetBusinessConfirmed)return {before,after,reportingConfirmed:false};
  throw new Error("安装器已完成，原连接尚未确认新版主机正常运行，请重新检查主机状态");
}
