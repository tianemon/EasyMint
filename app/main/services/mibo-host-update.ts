import type { MiBoHostRuntime, MiBoHostUpdate, MiBoLinkStatus } from "../../shared/mibo-runtime";
import type { MiBoDeployment } from "./mibo-deployment";

import {gt,valid,prerelease} from "semver";
import {readFileSync,existsSync} from "node:fs";
import {z} from "zod";
// A build hash identifies bytes but is never an ordinal.
const releasePattern=/^\d+\.\d+\.\d+(?:-(?:alpha|beta|rc)\.\d+)?$/u;
function release(value:string) {
  const canonical=value.replace(/-[0-9a-f]{12}$/u,"");
  return releasePattern.test(canonical) && valid(canonical)===canonical ? canonical:undefined;
}
export function newerMiBoRelease(candidate:string,installed:string,preview=false) {
  const a=release(candidate), b=release(installed);
  return !!(a && b && (preview || !prerelease(a)) && gt(a,b));
}
const manifest=z.object({schema:z.literal(1),version:z.string().max(64).regex(releasePattern).refine(x=>valid(x)===x),sha256:z.string().regex(/^[a-f0-9]{64}$/u)}).strict();
export function readMiBoRelease(file:string,archive:string) {
  try {return existsSync(archive)?manifest.parse(JSON.parse(readFileSync(file,"utf8"))):undefined;} catch {return undefined;}
}
export function matchingLinuxReceipt(link: MiBoLinkStatus, d?: MiBoDeployment) {
  return !!(link.mode==="remote" && d?.server.platform==="linux" && d.instanceId && d.instanceId===link.instanceId &&
    d.address===link.address && (d.state==="connected" || d.state==="installed"));
}
export function inspectMiBoUpdate(link: MiBoLinkStatus, runtime: MiBoHostRuntime|undefined,
  candidate: string, bundleExists: boolean, record?: MiBoDeployment, legacyVersion?: string, preview=false): MiBoHostUpdate|undefined {
  const info={actionable:false, instanceId:link.instanceId};
  if (link.state==="unconfigured") return record && ["connected","installed"].includes(record.state)
    ? {...info, detail:"mibo.update.saved"} : undefined;
  if (link.state==="offline") return {...info, detail:"mibo.update.offline"};
  const current=runtime?.version ?? legacyVersion;
  if (!current || !release(current)) return {...info, detail:"mibo.update.unknown"};
  if (runtime?.hosting==="easymint") return {...info,current,detail:"mibo.update.embedded"};
  if (!bundleExists || !release(candidate)) return {...info,current,detail:"mibo.update.noBundle"};
  if (!newerMiBoRelease(candidate,current,preview)) return {...info,current,detail:"mibo.update.current"};
  const detail=!link.access?.manage ? "mibo.update.manager" : !matchingLinuxReceipt(link,record)
    ? "mibo.update.original" : "";
  return {...info,current,available:candidate,actionable:!detail,detail:detail || "mibo.update.restart"};
}
