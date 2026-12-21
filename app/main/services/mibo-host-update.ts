import type { MiBoHostRuntime, MiBoHostUpdate, MiBoLinkStatus } from "../../shared/mibo-runtime";
import type { MiBoDeployment } from "./mibo-deployment";

import { gt, gte, valid, prerelease } from "semver";
import { readFileSync, existsSync } from "node:fs";
import { z } from "zod";

// Older launchers may append the runtime digest. It identifies bytes, not order.
const releasePattern = /^\d+\.\d+\.\d+(?:-(?:dev|rc)\.[1-9]\d*)?$/u;
const historicalPattern = /^\d+\.\d+\.\d+(?:-(?:alpha|beta|dev|rc)\.\d+)?$/u;
function release(value: string) {
  const canonical = value.replace(/-[0-9a-f]{12}$/u, "");
  return historicalPattern.test(canonical) && valid(canonical) === canonical ? canonical : undefined;
}

// Only these shipped desktop tags ever supplied a MiBo deployment archive.
// A future independent MiBo 1.10.0 must never be mistaken for legacy EasyMint.
const legacyDesktopVersions = new Set(["1.9.0", "1.9.1", "1.10.0", "1.10.1"]);
export function newerMiBoRelease(candidate: string, installed: string, preview = false, independent = false) {
  const a = release(candidate), b = release(installed);
  if (!a || !b || !releasePattern.test(a) || (!preview && prerelease(a))) return false;
  if (!independent && legacyDesktopVersions.has(b) && a.startsWith("0.")) {
    return gte(a, "0.2.1-dev.1");
  }
  return gt(a, b);
}

// Schema 1 used the desktop package's version. Never compare a stale EM bundle
// as a candidate on the independent MiBo release line.
const manifest = z.object({
  schema: z.literal(2),
  version: z.string().max(64).regex(releasePattern).refine(x => valid(x) === x),
  sha256: z.string().regex(/^[a-f0-9]{64}$/u),
  guardVersion: z.string().max(64).regex(releasePattern).refine(x=>valid(x)===x).optional(),
}).strict();
export function readMiBoRelease(file:string,archive:string) {
  try {return existsSync(archive)?manifest.parse(JSON.parse(readFileSync(file,"utf8"))):undefined;} catch {return undefined;}
}
// Build output is useful for deploying a test host, but a bare version on
// a development artifact is not evidence that the stable release is public.
export function canOfferBundledMiBoUpdate(candidate: string | undefined, {
  packaged, desktopVersion, explicitlyStaged,
}: { packaged: boolean; desktopVersion: string; explicitlyStaged: boolean }) {
  if (!candidate || !releasePattern.test(candidate)) return false;
  if (explicitlyStaged) return true;
  if (prerelease(candidate)) return true;
  return packaged && valid(desktopVersion) !== null && !prerelease(desktopVersion);
}
export function matchingMiBoDeploymentReceipt(link:MiBoLinkStatus,d?:MiBoDeployment){
  return !!(link.mode==="remote" && d?.instanceId && d.instanceId===link.instanceId &&
    d.address===link.address && (d.state==="connected" || d.state==="installed"));
}
export function matchingLinuxReceipt(link: MiBoLinkStatus, d?: MiBoDeployment) {
  return d?.server.platform==="linux"&&matchingMiBoDeploymentReceipt(link,d);
}
export function inspectMiBoUpdate(link: MiBoLinkStatus, runtime: MiBoHostRuntime|undefined,
  candidate: string, bundleExists: boolean, record?: MiBoDeployment, legacyVersion?: string, preview=false, offerBundle=true): MiBoHostUpdate|undefined {
  const info={actionable:false, instanceId:link.instanceId};
  if (link.state==="unconfigured") return record && ["connected","installed"].includes(record.state)
    ? {...info, detail:"mibo.update.saved"} : undefined;
  if (link.state==="offline") return {...info, detail:"mibo.update.offline"};
  const current=runtime?.version ?? legacyVersion;
  if (!current || !release(current)) return {...info, detail:"mibo.update.unknown"};
  if (runtime?.hosting==="easymint") return {...info,current,detail:"mibo.update.embedded"};
  if (!offerBundle) return {...info,current,detail:"mibo.update.noBundle"};
  if (!bundleExists || !release(candidate)) return {...info,current,detail:"mibo.update.noBundle"};
  if (!newerMiBoRelease(candidate,current,preview,runtime?.independentVersion)) return {...info,current,detail:"mibo.update.current"};
  const detail=!link.access?.manage ? "mibo.update.manager" : !matchingLinuxReceipt(link,record)
    ? "mibo.update.original" : "";
  return {...info,current,available:candidate,actionable:!detail,detail:detail || "mibo.update.restart"};
}
