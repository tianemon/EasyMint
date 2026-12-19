import path from "node:path";
import {setTimeout as delay} from "node:timers/promises";
import {z} from "zod";
import {miboProtocol,miBoDeviceAccess,miBoHostRuntime,type MiBoConnection} from "../../shared/mibo-runtime";
import type {MiBoDeployment} from "./mibo-deployment";
import {rpcRequest} from "./mibo-link";
import {currentLinuxMiBoVersion,deployMiBoBySsh} from "./mibo-ssh";
import {matchingLinuxReceipt,newerMiBoRelease,readMiBoRelease} from "./mibo-host-update";

const status=z.object({protocol:z.literal(miboProtocol),instanceId:z.uuid(),
  state:z.enum(["connected","needs-model"]),access:miBoDeviceAccess,hostRuntime:miBoHostRuntime.optional()});

// The settings IPC owns user confirmation. This executor takes an already paired
// target, never opens a second device session and never fetches conversations.
export async function applyMiBoHostUpdate(input:{
  target:MiBoConnection; receipt:MiBoDeployment; bundleDirectory:string; version:string;
  expectedInstanceId:string; preview?:boolean; stillCurrent:()=>boolean;
}) {
  const {target,receipt,bundleDirectory,version,expectedInstanceId,preview=false,stillCurrent}=input;
  const archive=path.join(bundleDirectory,"mibo-deploy.tar.gz");
  const release=readMiBoRelease(path.join(bundleDirectory,"mibo-release.json"),archive);
  const assertCurrent=()=>{if(!stillCurrent() || target.instanceId!==expectedInstanceId)
    throw new Error("MiBo 主机已切换，取消更新。");};
  assertCurrent();
  if(!release || release.version!==version ||
     !matchingLinuxReceipt({state:"connected",mode:"remote",instanceId:target.instanceId,address:target.url},receipt))
    throw new Error("未找到与目标主机匹配的发布包和部署回执。");
  const probe=async()=>{
    const host=status.parse(await rpcRequest(target.url,"/status",target.credential,undefined,target.certificate,6000));
    if(host.instanceId!==expectedInstanceId || !host.access.manage || host.hostRuntime?.hosting==="easymint")
      throw new Error("无法确认目标主机身份或管理权。");
    return host.hostRuntime;
  };
  const reported=await probe();
  const before=await currentLinuxMiBoVersion(receipt.server,expectedInstanceId);
  if((reported?.version !== undefined && reported.version !== before) || !newerMiBoRelease(version,before,preview,reported?.independentVersion))
    throw new Error("无法确认主机仍需要更新。");
  assertCurrent();
  await deployMiBoBySsh(receipt.server,version,archive,release.sha256);
  const after=await currentLinuxMiBoVersion(receipt.server,expectedInstanceId);
  if(after!==version) throw new Error("服务已重启，但运行版本不匹配。");
  // Do not mark success merely because the installer closed successfully.
  for(let attempt=0;attempt<3;attempt++){
    try {
      const running = await probe();
      if (running?.independentVersion && running.version === version) return {before, after};
    } catch { /* Backoff through restart. */ }
    if(attempt<2) await delay(500*(attempt+1));
  }
  throw new Error("安装器已完成，原连接尚未确认目标版本。请重新检查主机状态。");
}
