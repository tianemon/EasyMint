import { confirmInWorkspace } from "./workspace-confirmation";
import { isMiBoWorkspace, isPrimaryMiBoWorkspace } from "./mibo-workspace";
import { maxMiBoInlineBytes } from "./mibo-file-store";
import { downloadMiBoFile } from "./mibo-file-wire";
import { MiBoSavedDownloads } from "./mibo-saved-download";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { recognizeConnectionImage } from "./connection-ocr";
import { app, clipboard, dialog, BrowserWindow, ipcMain, Notification, net } from "electron";
import { z } from "zod";
import { miboCapabilities, miboChatMethods, miboConnectionMethods, miboConnectionData as connectionData, miboProtocol, miBoDeviceAccess, miBoDeviceInfo, miBoDeviceSettingsAction,
  miBoHostRuntime, miBoClientDeviceRuntime, miBoPairingInput, miBoMobilePairing, miBoMobilePairRequest, capabilityId, defaultMiBoCapabilities, type MiBoConnection,
  type MiBoDeviceSettingsResult, type MiBoLinkStatus, type MiBoUpdateProgress, type MiBoUpdateStep, type MiBoRecovery, type MiBoMobilePairing, type MiBoMobilePairRequest } from "../../shared/mibo-runtime";
import { imageExtensions, textExtensions, attachmentFormat, checkAttachmentCount, checkAttachmentSize } from "../../shared/mintbot-attachments";
import {MINTBOT_STYLES,type MintBotStyle} from "../../shared/mintbot";
import {isPetEmotion} from "../../shared/mibo-pet";
import type { MintBotCompanionState, MintBotAvailability, MintBotCachedHistory, MintBotHistoryPage, MintBotUpload, MintBotView } from "../../shared/mintbot";
import type { AgentService } from "./agent-service";
import type { ProjectService } from "./project-service";
import type { Store } from "./store";
import { getNativeConfig } from "./native-config";
import { getResourcesDir } from "../utils/paths";
import { mintBotProfileStore,parseMiBoAppearance } from "./mintbot-profile";
import { defaultMiBoLanPort, miboConfigureInput, miboLanTarget, isMiBoRenderer, readMiBoDesktopSettings,
  saveMiBoDesktopSettings, type MiBoDesktopSettings, type MiBoLanTarget } from "./mibo-desktop-settings";
import { connectMiBoInvitation, loopback, miboError, miBoFingerprint, parseMiBoAddress, rpcRequest, unlinkMiBoConnection, watchMiBoEvents } from "./mibo-link";
import { miBoLanAddresses, miBoLanTls, resolveMiBoLanHost } from "./mibo-lan";
import { RemoteAccess, hasRemote } from "./mibo-remote/controller";
import { miBoDevice } from "./mibo-device";
import { miBoLiveCredentials } from "./mibo-live-settings";
import { registerMiBoLiveDesktop } from "./mibo-live-desktop";
import { miBoDeviceGrants } from "./mibo-device-grants";
import { miBoBuildVersion } from "./mibo-version";
import {miboLocalBootMs,miboWorkerStopMs,miboWorkerReadyMs,miBoHostRecovery,miBoHostRecoveryStatusPath,miBoHostRecoveryRestartPath,type MiBoHostRecovery,miBoColdStartEvent,miBoHostUpdateEvents,type MiBoHostUpdateEvents,type MiBoHostUpdateEvent,type MiBoHostUpdateState} from "../../shared/mibo-host-update";
import { watchDesktopMiBoRecovery } from "./mibo-desktop-recovery";
import { atomicWrite } from "./native-config-storage";
import { DesktopMiBoUpdater } from "./mibo-desktop-updater";
import { readDesktopMiBoBundle } from "./mibo-desktop-bundle";
import { applyMiBoHostUpdate } from "./mibo-apply-update";
import { canOfferBundledMiBoUpdate, inspectMiBoUpdate, matchingMiBoDeploymentReceipt, matchingLinuxReceipt, newerMiBoRelease, readMiBoRelease } from "./mibo-host-update";
import { deployMiBoBySsh, inviteMiBoBySsh, testMiBoSsh, sshTargetSchema } from "./mibo-ssh";
import { readMiBoDeployment, readMiBoDeployments, saveMiBoDeployment, saveMiBoDeployments, type MiBoDeployment } from "./mibo-deployment";
import {miBoDesktopHosts} from "./mibo-desktop-hosts";
import {easyMintSshSettings} from "./easymint-ssh-settings";
import {easyMintSshAction,type EasyMintSshResult} from "../../shared/easymint-ssh";
import { getDefineToolFn } from "./pi-sdk";
import {MiBoActorFeed} from "./mibo-actor-feed";
import {CompanionResults, type CompanionResult} from "./mibo-companion-results";
import { MiBoHistoryCache } from "./mibo-history-cache";
import { t } from "./ui-language";

// The standalone host also imports setup-tool definitions through agent-service.
// Its build removes this desktop-only dependency rather than emulating Electron protocol.
const deliveryReceipt = z.object({
  id: z.uuid(), name: z.string(), size: z.number().int().nonnegative(), sha256: z.string().regex(/^[0-9a-f]{64}$/u),
});

const desktopPreview = process.env.EASYMINT_STANDALONE === "true" ? undefined : () => import("./mibo-delivery-preview");

const serviceStatus = z.object({ protocol: z.number(), hostUpdateProtocol:z.number().optional(), hostUpdateProgress:z.number().optional(), hostUpdateComponents:z.number().optional(),hostGuardVersion:z.string().optional(), hostGuardRestartAvailable:z.unknown().optional(), hostUpdateTopology:z.unknown().optional(), hostRecoveryProtocol:z.number().optional(),hostUpgradeProbe:z.number().optional(), hostUpdateEvents:z.unknown().optional().transform(value=>miBoHostUpdateEvents.safeParse(value).data), petProtocol:z.number().optional(), petEmotions:z.boolean().optional(), petProps:z.boolean().optional(), instanceId: z.uuid(), authPath: z.string(), modelsPath: z.string(),
  state: z.enum(["connected", "needs-model"]), model: z.unknown(), modelError: z.string().optional(), capabilities: z.array(z.unknown()),
  activePlans: z.array(z.unknown()).optional(), providerConfigured: z.boolean().optional(), historyPaging: z.boolean().optional(),
  imageSettings:z.boolean().optional(), appearanceStyle:z.enum(MINTBOT_STYLES).optional(), hostRuntime: miBoHostRuntime.optional(), clientDevice: miBoClientDeviceRuntime.optional(), ownerId: z.uuid().optional(), access: miBoDeviceAccess.optional() });
const historyLimit = z.number().int().positive().optional();
const replicaPageSize = 80;

const updateStepOrder:readonly MiBoUpdateStep[]=["sending","receiving","received","unpacking","installing","restarting","verifying"];
const updateStepRank=(step?:MiBoUpdateStep)=>step?updateStepOrder.indexOf(step):-1;
function activeUpdateStage(state:MiBoHostUpdateState) {
  return !!state.step && (state.phase==="preparing"||state.phase==="restarting") && !state.failedStep && !state.rollback;
}

function disconnectedLink({ target, paused }: MiBoDesktopSettings, localHost?: MiBoConnection): MiBoLinkStatus {
  if (!target) return { state: "unconfigured" };
  const host = target.mode === "remote" ? target : localHost;
  return { state: "offline", mode: target.mode, instanceId: host?.instanceId, address: host?.url, ...(paused ? { paused: true } : {}) };
}

type DeploymentReceipt = Omit<MiBoDeployment, "server" | "certificate"> & { target: string; platform: "windows" | "linux" };
type SetupStatus = { connection: MiBoLinkStatus; deployment?: DeploymentReceipt };
type SetupReceipt = { deployment:DeploymentReceipt; connection?:MiBoLinkStatus };
type ProviderCopyReceipt = { provider: string; copiedApiKey: boolean; setup: SetupStatus };
type DeploymentAddress = { url?: string; certificate?: string; fingerprint?: string; instanceId?: string };
type ProviderChoice = "copy_provider" | "new_provider";
interface ProviderSetup {
  choices: Array<{ action: string; label: string }>;
  providers: Array<{ id: string; name: string; model: string }>;
  defaultProvider: string | null;
  firstChoiceFor?: string;
  instanceId?: string;
  destination?: string;
  authPath?: string;
  modelsPath?: string;
}
export interface SetupController {
  appearanceStyle?():MintBotStyle|undefined;
  actorSnapshot?():Promise<MintBotCompanionState>;
  throwCard?(signal:import("../../shared/mibo-file-throw").ThrowSignal):Promise<import("../../shared/mibo-file-throw").ThrowStatus>;
  directPet?(touch:import("../../shared/mibo-pet").PetTouch):Promise<unknown>;
  refreshCompanion?():void;
  status(): SetupStatus;
  connectionEpoch(): number;
  savedHosts():import("../../shared/mibo-runtime").MiBoSavedHost[];
  selectRemote(instanceId:string,owner?:BrowserWindow):Promise<{status:"done"|"declined"}>;
  sshConfig(input:unknown):Promise<EasyMintSshResult>;
  launchLocal(lan?: MiBoLanTarget | null): Promise<string>;
  pair(url: string, invite: string, certificate?: string, fingerprint?: string, instanceId?:string): Promise<void>;
  invite(instanceId?: string): Promise<{ status: "done"; expiresAt: number }>;
  providerOptions(instanceId?: string): Promise<ProviderSetup>;
  providerFiles(): { authPath?: string; modelsPath?: string };
  copyProvider(provider?: string, instanceId?: string): Promise<ProviderCopyReceipt>;
  install(target: z.infer<typeof sshTargetSchema>, signal?: AbortSignal, requester?: () => BrowserWindow | undefined, sshId?:string): Promise<SetupReceipt | { cancelled: true }>;
  verify(id?: string): Promise<SetupStatus | SetupReceipt>;
  pairDeployment(id: string, address: DeploymentAddress): Promise<SetupReceipt>;
  setupInstance(setupId?: string, instanceId?: string): string;
  config(patch: unknown, instanceId?: string): Promise<unknown>;
  grant(enabled: boolean, instanceId?: string, signal?: AbortSignal, requester?: () => BrowserWindow | undefined): Promise<unknown>;
  devices(instanceId?: string): Promise<unknown>;
  revokeDevice(instanceId?: string): Promise<unknown>;
  models(query?: string, instanceId?: string): Promise<unknown>;
  localProjects(): unknown;
  /** 手机端发起配对：挂起到用户在桌面端点「允许」，期间不签发邀请。 */
  requestMobilePairing(deviceId: string, deviceName: string): Promise<MiBoMobilePairing>;
  acceptMobilePairing(requestId: string): Promise<boolean>;
  rejectMobilePairing(requestId: string): boolean;
  listPendingMobilePairs(): MiBoMobilePairRequest[];
}
let current: SetupController | undefined;

export function registerMiBoDesktop(store: Store, projects: ProjectService, agents: AgentService, renderer: string, _preload: string,
  /** 手机 App 通道的实时状态：只读，用来判断二维码能不能出（端口与是否在监听） */
  remoteTerminal?: { isRunning(): boolean; listeningPortNumber(): number },
  isolatedPreview?: { bundleDirectory: string }, onEnabledChanged?: ()=>void, companion?: {enabled():boolean; receive(result:CompanionResult):void; clear():void;bindVoicePet?():import("./mibo-live-pet-stage").VoiceStage|undefined;petTicket?():import("../../shared/mibo-pet").PetTicket|undefined;performPet?(payload:unknown):boolean;actorEnabled?():boolean;actorState?(s:MintBotCompanionState):void}): SetupController {
  const home = store.getDataDir();
  const localRoot = path.join(home, "mintbot");
  const remoteAccess = process.platform==="darwin" ? new RemoteAccess(home,
    path.join(app.isPackaged ? getResourcesDir() : path.resolve(__dirname,"../../../temp/runtime-resources"), "easytier","easytier-core"),
    ()=>announce("mintbot:devices-changed")) : undefined;
  const savedDownloads=new MiBoSavedDownloads(localRoot);
  setTimeout(()=>{void savedDownloads.recover().catch(()=>{});},30_000).unref();
  const hostStore=miBoDesktopHosts(home),sshSettings=easyMintSshSettings(home);
  const history = new MiBoHistoryCache(home);
  let configuration = readMiBoDesktopSettings(home);
  let socket: (() => void) | undefined;
  // A replacement socket resumes the same instance's durable journal.
  let eventCursor: { instanceId: string; after: number } | undefined;
  let device: ReturnType<typeof miBoDevice> | undefined;
  let connection: MiBoConnection | undefined;
  let state = disconnectedLink(configuration);
  let service: z.infer<typeof serviceStatus> | undefined;
  let local: ChildProcessWithoutNullStreams | undefined;
  let localHost: MiBoConnection | undefined;
  const openViews = new Map<Electron.WebContents, () => void>();
  function trustedWorkspace(win: BrowserWindow | null | undefined): win is BrowserWindow {
    if (!win || win.isDestroyed() || win.webContents.isDestroyed() || !isMiBoWorkspace(win.webContents)) return false;
    try { return isMiBoRenderer({sender:win.webContents,senderFrame:win.webContents.mainFrame},renderer); }
    catch { return false; } // The main frame can disappear between native window callbacks.
  }
  function senderWindow(event: Electron.IpcMainInvokeEvent) {
    const owner = BrowserWindow.fromWebContents(event.sender);
    if (!trustedWorkspace(owner)) throw new Error("请通过 EasyMint 操作 MiBo。");
    return owner;
  }
  let starting: Promise<MiBoConnection> | undefined;
  let launching: Promise<string> | undefined;
  let stoppingLocal: Promise<void> | undefined;
  let connectAttempt = 0;
  let deployment = readMiBoDeployment(home);
  const deployments=readMiBoDeployments(home);
  if(deployment)deployments.set(deployment.id,deployment);
  let installation: Promise<void> | undefined;
  let pairingDeployment: Promise<void> | undefined;
  const pendingDeployments=new Map<string,MiBoConnection>();
  let lifecycle = 0;
  let localHostGeneration = 0;
  let statusRead: { target: MiBoConnection; promise: Promise<void> } | undefined;
  let lastRecovery: MiBoRecovery | undefined;
  let serviceRecovery: {target:MiBoConnection;status:MiBoHostRecovery}|undefined;
  let recoveryRead:{target:MiBoConnection;promise:Promise<void>}|undefined;
  let restartRequest:MiBoConnection|undefined,lastCanRestart=false;
  function recoveryTarget(){return connection??(configuration.target?.mode==="remote"?configuration.target:localHost);}
  function canRestartService(){
    return state.state==="offline"&&!configuration.paused&&configuration.enabled&&!quitting&&!remoteNetworkOffline()&&
      !!serviceRecovery&&serviceRecovery.target===recoveryTarget()&&serviceRecovery.status.canRestart;
  }
  function refreshServiceRecovery(target:MiBoConnection|undefined=recoveryTarget()){
    if(!target||quitting||configuration.paused||!configuration.enabled||target!==recoveryTarget())return Promise.resolve();
    if(recoveryRead?.target===target)return recoveryRead.promise;
    const epoch=lifecycle;
    const promise=(async()=>{
      let status:MiBoHostRecovery|undefined;
      try{
        status=miBoHostRecovery.parse(await rpcRequest(target.url,miBoHostRecoveryStatusPath,target.credential,
          {instanceId:target.instanceId},target.certificate,4_000));
        if(status.instanceId!==target.instanceId)status=undefined;
      }catch{/* An offline or older guard cannot offer service recovery. */}
      if(epoch!==lifecycle||target!==recoveryTarget()||state.state!=="offline")return;
      serviceRecovery=status?{target,status}:undefined;
      announce(null);
    })().finally(()=>{if(recoveryRead?.promise===promise)recoveryRead=undefined;});
    recoveryRead={target,promise};
    return promise;
  }
  let localBootStatus: MiBoRecovery | undefined, detachBootWatch: (()=>void) | undefined;
  let eventsLost=false;
  let guard:{target:MiBoConnection;capability:MiBoHostUpdateEvents;close:()=>void;frame?:MiBoHostUpdateEvent;lastProgress?:MiBoHostUpdateState;operationId?:string}|undefined;
  // Persist only previously authenticated same-origin capability and LAN mode.
  // An ephemeral loopback port never survives this desktop process.
  const recoveryFile=path.join(home,"mibo-desktop-recovery.json");
  const recoveryRecords=z.record(z.string(),z.object({events:z.literal(true).optional(),lan:z.literal(true).optional()}));
  const priorRecovery=(()=>{try{return recoveryRecords.parse(JSON.parse(readFileSync(recoveryFile,"utf8")));}catch{return {} as z.infer<typeof recoveryRecords>;}})();
  function recoveryKey(target:MiBoConnection){
    return createHash("sha256").update(JSON.stringify([target.instanceId,parseMiBoAddress(target.url).origin,target.deviceId,target.certificate])).digest("hex");
  }
  function rememberedRecovery(target:MiBoConnection|undefined){
    if(!target)return undefined;
    try{return priorRecovery[recoveryKey(target)];}catch{return undefined;}
  }
  function rememberRecovery(target:MiBoConnection,status:z.output<typeof serviceStatus>){
    if(configuration.target?.mode!=="remote")return;
    const key=recoveryKey(target);
    const next={...(status.hostUpdateEvents?.port===undefined&&status.hostUpdateEvents?{events:true as const}:{}),
      ...(status.hostRuntime?.deploymentMode==="lan"?{lan:true as const}:{})};
    if(priorRecovery[key]?.events===next.events&&priorRecovery[key]?.lan===next.lan)return;
    if(next.events||next.lan)priorRecovery[key]=next;
    else delete priorRecovery[key];
    try{atomicWrite(recoveryFile,JSON.stringify(priorRecovery));}catch{/* fallback remains ordinary reconnect */}
  }
  let quitting = false;
  let latestHistoryRequest = 0;
  let backfilling: MiBoConnection | undefined;
  let backgroundHistory: { target: MiBoConnection; refreshAgain: boolean } | undefined;

  let updater:DesktopMiBoUpdater|undefined;
  // Older hosts cannot install an authenticated remote package yet. Keep the
  // original, already-authorized deployment path as a one-time bridge only.
  const devBundle=process.env.EASYMINT_DEV_MIBO_UPDATE_BUNDLE_DIR;
  const stagedBundle=!app.isPackaged&&(isolatedPreview?.bundleDirectory||(devBundle&&path.isAbsolute(devBundle)?devBundle:undefined));
  const bundleDirectory=app.isPackaged?path.join(getResourcesDir(),"mibo-deploy"):stagedBundle||__dirname;
  const bundledRelease=readMiBoRelease(path.join(bundleDirectory,"mibo-release.json"),path.join(bundleDirectory,"mibo-deploy.tar.gz"));
  const bundleMetadata=readDesktopMiBoBundle(bundleDirectory,bundledRelease);
  const preview=!!stagedBundle||miBoBuildVersion.includes("-");
  const offerBundle=canOfferBundledMiBoUpdate(bundledRelease?.version,{packaged:app.isPackaged,desktopVersion:app.getVersion(),explicitlyStaged:!!stagedBundle});
  let bridge:{connection:MiBoConnection;version:string;verified:boolean;progress?:MiBoUpdateProgress}|undefined;
  function legacyOffer():import("../../shared/mibo-runtime").MiBoHostUpdate|undefined {
    const info=inspectMiBoUpdate(state,service?.hostRuntime,bundledRelease?.version??"",!!bundledRelease,legacyReceipt(),undefined,preview,offerBundle);
    if(!info)return undefined;
    if(service?.hostUpdateProtocol!==undefined)return {...info,available:undefined,actionable:false,detail:"mibo.update.unknown"};
    if(["mibo.update.noBundle","mibo.update.unknown","mibo.update.original"].includes(info.detail))return {...info,detail:"mibo.update.legacy"};
    if(info.actionable && service?.hostRuntime?.platform!=="linux")return {...info,actionable:false,detail:"mibo.update.legacy"};
    return info;
  }
  function legacyReceipt(){
    if(matchingLinuxReceipt(state,deployment))return deployment;
    return [...deployments.values()].reverse().find(row=>matchingLinuxReceipt(state,row));
  }
  function launcherReceipt(){
    return [deployment,...[...deployments.values()].reverse()].find(row=>matchingMiBoDeploymentReceipt(state,row));
  }
  function needsLauncherRefresh(){
    const runtime=service?.hostRuntime;
    return !!(offerBundle&&bundledRelease?.guardVersion&&state.mode==="remote"&&runtime?.hosting==="standalone"&&
      service?.hostUpdateTopology===1&&(service.hostRecoveryProtocol!==1 || (service.hostUpgradeProbe!==1 && !!launcherReceipt() && bundledRelease.version!==runtime.version))&&(runtime.platform==="linux"||runtime.platform==="win32"));
  }
  function needsGuardBootstrap(){
    const runtime=service?.hostRuntime;
    return !!(offerBundle&&bundledRelease?.guardVersion&&state.mode==="remote"&&runtime?.hosting==="standalone"&&
      (runtime.platform==="linux"||runtime.platform==="win32")&&!service?.hostGuardVersion&&service?.hostUpdateComponents!==1&&
      (service?.hostUpdateProtocol===undefined||service.hostUpdateProtocol===2));
  }
  function guardBootstrapOffer():import("../../shared/mibo-runtime").MiBoHostUpdate {
    const runtime=service?.hostRuntime, current=runtime?.version, candidate=bundledRelease!.version;
    const base={instanceId:state.instanceId,current,actionable:false};
    if(!current) return {...base,detail:"mibo.update.unknown"};
    if(needsLauncherRefresh() && observingHostUpdate())return updater?.offer??{...base,detail:"mibo.update.preparing"};
    if(current!==candidate&&!newerMiBoRelease(candidate,current,preview,runtime?.independentVersion))
      return {...base,detail:"mibo.update.current"};
    if(!state.access?.manage) return {...base,detail:"mibo.update.manager"};
    if(!launcherReceipt()) return {...base,detail:"mibo.update.guardBootstrapOriginal"};
    if(!bundleMetadata) return {...base,detail:"mibo.update.noBundle"};
    return {...base,available:candidate,actionable:true,detail:"mibo.update.restart"};
  }
  function hostUpdate():import("../../shared/mibo-runtime").MiBoHostUpdate|undefined {
    if(state.state==="unconfigured")return undefined;
    const base={instanceId:state.instanceId,current:service?.hostRuntime?.version,actionable:false};
    const bootstrapping=connection&&bridge?.connection===connection?bridge:undefined;
    const witness=guard?.frame?.state;
    const activeOffer=observingHostUpdate()?updater?.offer:undefined;
    const guardedTarget=guard?.operationId&&guard.target.instanceId===state.instanceId
      ? (guard.lastProgress?.target??(witness?.updateId===guard.operationId&&witness?.phase!=="idle"?witness?.target:undefined)) : undefined;
    const target=activeOffer?.target??(bootstrapping&&!bootstrapping.verified?bootstrapping.version:undefined)??guardedTarget;
    // The first installation has no pre-existing progress producer. Do not
    // inherit a stale progress view while the new guard is being verified.
    if(bootstrapping&&!bootstrapping.verified)return {...base,target:bootstrapping.version,
      ...(bootstrapping.progress?{progress:bootstrapping.progress,liveProgress:true}:{}),
      detail:bootstrapping.progress?.step==="verifying"?"mibo.update.verifying":state.state==="offline"?"mibo.update.reconnecting":"mibo.update.preparing"};
    const existing=activeOffer?.progress, updateId=existing?.updateId??guard?.operationId;
    const matches=(observed:MiBoHostUpdateState|undefined):observed is MiBoHostUpdateState=>!!observed&&!!target&&!!updateId&&
      !!guard&&(!connection||guard.target===connection)&&guard.target.instanceId===state.instanceId&&
      observed.instanceId===state.instanceId&&observed.target===target&&observed.updateId===updateId&&
      (!activeOffer?.targetGuard||observed.targetGuard===activeOffer.targetGuard);
    const cached=guard?.lastProgress;
    const projected=matches(cached)&&!existing?.confirmed&&!existing?.failedStep&&updateStepRank(cached.step)>=updateStepRank(existing?.step)
      ?cached:undefined;
    const failure=matches(witness)&&witness.phase==="failed"?witness:undefined;
    const combined=(observed:MiBoHostUpdateState):MiBoUpdateProgress=>{
      const transfer=observed.transfer, previous=existing?.received;
      const received=transfer&&(!previous||previous.total!==transfer.totalBytes||previous.bytes<transfer.receivedBytes)
        ?{bytes:transfer.receivedBytes,total:transfer.totalBytes}:previous;
      return {...existing,updateId:observed.updateId,step:observed.step??existing?.step,failedStep:observed.failedStep,
        rollback:observed.rollback,triggeredBy:observed.triggeredBy?.label??existing?.triggeredBy,received,
        live:observed===witness&&activeUpdateStage(observed)};
    };
    if(state.state==="offline"){
      const observed=failure??projected;
      const progress=observed?combined(observed):existing;
      return {...base,target,guardVersion:updater?.offer.guardVersion,targetGuard:activeOffer?.targetGuard??observed?.targetGuard,detail:target?"mibo.update.reconnecting":"mibo.update.offline",
        progress:target?progress:undefined,error:failure?.error,liveProgress:updater?.offer.liveProgress,recovery:currentRecovery()};
    }
    if(activeOffer?.liveProgress&&projected) {
      const progress=combined(projected);
      return {...activeOffer,detail:progress.live?(projected.phase==="restarting"?"mibo.update.restarting":"mibo.update.preparing"):activeOffer.detail,progress};
    }
    if(bootstrapping?.verified && base.current===bootstrapping.version && (!updater || ["mibo.update.current","mibo.update.checking"].includes(updater.offer.detail)))
      return {...updater?.offer,...base,progress:undefined,liveProgress:undefined,detail:"mibo.update.succeeded"};
    return needsGuardBootstrap()||needsLauncherRefresh()?guardBootstrapOffer():updater?.offer??legacyOffer();
  }
  function syncUpdater(target:MiBoConnection,status:z.output<typeof serviceStatus>,refresh:boolean){
    if(status.hostUpdateProtocol!==2){updater?.close();updater=undefined;return;}
    if(!updater){
      const bundled=offerBundle?bundleMetadata:undefined;
      updater=new DesktopMiBoUpdater(target,status.hostRuntime?.version,()=>{syncRecovery(target);announce();},bundled);refresh=true;
    }
    if(updater.setProgressProtocol(status.hostUpdateProgress===1))refresh=true;
    if(updater.setComponentsProtocol(status.hostUpdateComponents===1))refresh=true;
    if(refresh)void updater.refresh();
  }
  async function upgradeHost(owner:BrowserWindow,instanceId:string,version:string) {
    const refreshLauncher=needsLauncherRefresh(),guardBootstrap=needsGuardBootstrap()||refreshLauncher;
    const selectedReceipt=()=>guardBootstrap?launcherReceipt():legacyReceipt();
    const active=guardBootstrap?undefined:updater,target=connection,receipt=selectedReceipt();
    const bootstrapGuard=guardBootstrap?bundledRelease?.guardVersion:undefined;
    function check(){
      const offer=guardBootstrap?guardBootstrapOffer():active?.offer??legacyOffer();
      if(guardBootstrap!==(needsGuardBootstrap()||needsLauncherRefresh())||refreshLauncher!==needsLauncherRefresh()||!guardBootstrap&&active!==updater || !target || target!==connection || target.instanceId!==instanceId ||
         state.state==="offline" || !configuration.enabled || !offer?.actionable || offer.available!==version ||
         (!active && (!receipt || receipt!==selectedReceipt() || installation || pairingDeployment || bundledRelease?.version!==version)))
        throw new Error("主机状态已变化，请重新检查版本。");
    }
    check();
    const guardOnly=active?.offer.current===version?active.offer.availableGuard:undefined;
    const accepted=await confirmInWorkspace(owner,{title:guardOnly?"更新 MiBo？":"更新 MiBo 主机至 "+version+"？",
      message:"服务将短暂重启，配置、配对和聊天历史会保留",confirmText:"更新 MiBo",cancelText:"取消"});
    if(!accepted)return {status:"declined" as const};
    check();
    if(active)return active.apply(version);
    await updateStatus();
    check();
    if(!target||!receipt)throw new Error("主机未连接。");
    const operation={connection:target,version,verified:false};
    bridge=operation;
    const stillSelected=()=>!quitting&&configuration.enabled&&target===connection&&receipt===selectedReceipt();
    let reportingUnconfirmed=false;
    const job=(async()=>{
      const {after,reportingConfirmed}=await applyMiBoHostUpdate({target,receipt,bundleDirectory,version,expectedInstanceId:instanceId,preview,bootstrapGuard,refreshLauncher,
        onStep:step=>{
          if(bridge!==operation||!stillSelected())return;
          bridge.progress={step,live:true};
          announce(null);
        },
        stillSelected,stillCurrent:()=>stillSelected()&&state.state!=="offline"&&!!state.access?.manage});
      reportingUnconfirmed=!reportingConfirmed;
      if(reportingConfirmed){
        operation.verified=true;
        receipt.version=after;persistDeployment(receipt);
      }
    })();
    installation=job;
    announce();
    try{await job;}finally{
      installation=undefined;
      if(bridge===operation&&!operation.verified)bridge=undefined;
      await updateStatus();
      announce();
    }
    return {status:reportingUnconfirmed?"updated-reporting-unconfirmed" as const:"done" as const};
  }
  function save(next: MiBoDesktopSettings,forget?:string) {
    hostStore.next(configuration.target,next.target,forget);
    saveMiBoDesktopSettings(home,next);
    configuration = next;
  }
  function savedHosts(){
    try{return hostStore.withTarget(configuration.target).remotes.map(({instanceId,url,sshId})=>({instanceId,address:url,sshId}));}
    catch{
      const target=configuration.target;
      return target?.mode==="remote"?[{instanceId:target.instanceId,address:target.url}]:[];
    }
  }
  function requireEnabled() {
    if (!configuration.enabled || quitting) throw new Error("请在 EasyMint 设置中启用 MiBo。");
  }
  function systemOffline() { return net?.isOnline?.() === false; }
  function remoteNetworkOffline() {
    const url=state.address&&URL.parse(state.address);
    return state.mode==="remote" && !!url && !loopback(url.hostname) && systemOffline();
  }
  function observingHostUpdate() {
    const phase=updater?.offer.detail;
    return phase==="mibo.update.submitting"||phase==="mibo.update.preparing"||phase==="mibo.update.restarting"||phase==="mibo.update.verifying"||phase==="mibo.update.reconnecting";
  }
  function stopRecovery(){
    const current=guard;guard=undefined;current?.close();
  }
  function syncRecovery(target:MiBoConnection|undefined=connection, startupRetry?:()=>void){
    const selected=configuration.target, epoch=lifecycle;
    const valid=()=>!!target&&!quitting&&configuration.enabled&&!configuration.paused&&epoch===lifecycle&&
      (connection===target || !connection&&selected===target&&configuration.target===selected);
    if(!target||!valid()||remoteNetworkOffline()){
      stopRecovery();
      return;
    }
    const scoped=connection===target?service:undefined;
    const capability=scoped ? scoped.hostUpdateEvents : rememberedRecovery(target)?.events?{protocol:1 as const}:undefined;
    const offer=updater?.offer;
    const updating=observingHostUpdate();
    if(guard?.operationId&&offer?.progress?.updateId===guard.operationId&&
      (offer.detail==="mibo.update.succeeded"||offer.detail==="mibo.update.failed")){
      stopRecovery();
      return;
    }
    const localListener=selected?.mode==="local"&&localHost===target&&!!local&&local.exitCode===null&&local.signalCode===null;
    if(!capability || capability.port!==undefined&&!localListener || (!startupRetry&&!updating&&!eventsLost&&state.state!=="offline")){
      stopRecovery();
      return;
    }
    if(guard?.target===target&&guard.capability.port===capability.port)return;
    stopRecovery();
    const current:NonNullable<typeof guard>={target,capability,close:()=>{},operationId:updating?offer?.progress?.updateId:undefined};
    guard=current;
    current.close=watchDesktopMiBoRecovery(target,capability,()=>guard===current&&valid(),frame=>{
      if(guard!==current||!valid()||frame.state.instanceId!==target.instanceId)return;
      // A prior failed attempt stays visible in idle settings but does not own
      // the next unrelated outage. Only an active update can constrain frames.
      const latest=observingHostUpdate()?updater?.offer:undefined;
      const observed=frame.state;
      // A previous/other same-version attempt cannot change the current progress.
      const authoritative=latest?.progress?.updateId;
      if(authoritative&&current.operationId!==authoritative){current.operationId=authoritative;current.frame=undefined;current.lastProgress=undefined;}
      if(current.operationId && observed.updateId!==current.operationId)return;
      if(latest&&observed.updateId&&updater?.isPreviousAttempt(observed.updateId)&&observed.updateId!==authoritative)return;
      if(latest?.target){
        if(observed.target!==latest.target||latest.targetGuard&&observed.targetGuard!==latest.targetGuard)return;
        if(!current.operationId&&observed.phase!=="preparing"&&observed.phase!=="restarting")return;
      }
      if(observed.phase==="preparing"||observed.phase==="restarting")current.operationId??=observed.updateId;
      const previous=current.frame;
      if(observed.updateId&&observed.updateId===current.operationId&&activeUpdateStage(observed)&&
        updateStepRank(observed.step)>=updateStepRank(current.lastProgress?.step))current.lastProgress=observed;
      current.frame=frame;
      announce(null);
      if(frame.workerReady&&(!previous?.workerReady||previous.state.phase!==observed.phase)){
        if(startupRetry)startupRetry();
        else void updateStatus().then(()=>{
          if(guard===current&&valid())void updater?.refresh();
        });
      }
    },()=>{
      if(guard!==current||!valid()||!current.frame)return;
      current.frame=undefined;announce(null);
    },{localListener,activeUpdate:observingHostUpdate});
  }
  function currentRecovery():MiBoRecovery|undefined {
    if (state.paused || !configuration.enabled || quitting) return undefined;
    if (localBootStatus && (state.state==="unconfigured" || state.state==="offline"&&state.mode==="local")) return localBootStatus;
    if (state.state!=="offline") return undefined;
    if (remoteNetworkOffline()) return "network-offline";
    if(serviceRecovery?.target===recoveryTarget()&&serviceRecovery){
      const worker=serviceRecovery.status.workerState;
      if(worker==="stopped")return "stopped";
      if(worker==="failed")return "failed";
      if(worker==="starting")return "starting";
      if(worker==="ready")return "reconnecting";
    }
    if(guard?.frame){
      const {state:host,workerReady,workerState}=guard.frame;
      if(workerState==="stopped")return "stopped";
      // Older launchers used "failed" for every unexpected exit. Only a
      // witnessed update failure is evidence of a failed startup.
      if(workerState==="failed")return host.phase==="failed"&&host.updateId===guard.operationId?"failed":"stopped";
      if(host.updateId&&host.updateId===guard.operationId){
        if(host.rollback==="attempting")return "recovering";
        if(host.phase==="failed"&&!workerReady)return "failed";
        if(host.phase==="restarting")return "restarting";
        if(host.phase==="preparing")return "updating";
      }
      if(workerState==="starting")return "starting";
      if(workerReady)return "reconnecting";
    }
    if (state.mode==="remote" && (service?.hostRuntime?.deploymentMode==="lan" ||
      rememberedRecovery(configuration.target?.mode==="remote"?configuration.target:undefined)?.lan)) return "lan-unreachable";
  }
  function canRestartGuard() {
    return !quitting && configuration.enabled && !configuration.paused && state.state==="connected" &&
      state.access?.manage===true && service?.instanceId===connection?.instanceId &&
      service?.hostUpdateTopology===1 && service.hostGuardRestartAvailable===1;
  }
  function shownLink():MiBoLinkStatus {
    const recovery=currentRecovery();
    const pairing=connection??(configuration.target?.mode==="remote"?configuration.target:localHost);
    return {...state,...(pairing?.instanceId===state.instanceId && pairing?{deviceId:pairing.deviceId}:{}),
      ...(recovery?{recovery}:{}),...(canRestartService()?{canRestartService:true as const}:{})};
  }
  let lastHostNotice: string | undefined;
  function announce(channel: string|null = "mintbot:changed", value?: unknown) {
    const notice = configuration.enabled ? hostUpdate() : undefined;
    const key = JSON.stringify(notice);
    const noticeChanged = key !== lastHostNotice;
    lastHostNotice = key;
    const recovery=currentRecovery();
    const restartable=canRestartService();
    const changedRecovery=recovery!==lastRecovery||restartable!==lastCanRestart;
    lastCanRestart=restartable;
    lastRecovery=recovery;
    for (const window of BrowserWindow.getAllWindows()) if (trustedWorkspace(window)) {
      if (noticeChanged) window.webContents.send("mibo:host-update-notice",notice);
      if(channel)window.webContents.send(channel, value);
      else if(changedRecovery)window.webContents.send("mintbot:changed");
      if(changedRecovery && channel!=="mintbot:devices-changed")window.webContents.send("mintbot:devices-changed");
    }
  }
  const actorFeed=new MiBoActorFeed(
    ()=>!!companion?.actorEnabled?.() && !!connection && !quitting && configuration.enabled && state.state!=="offline",
    ()=>rpc("companion-state",[]),s=>companion?.actorState?.(s),
  );
  const companionResults=new CompanionResults();
  let companionEpoch=0, resultRequest=0, observedRequest=0, observedGeneration="";
  function clearCompanion(){
    companionEpoch++;observedGeneration="";companionResults.reset();companion?.clear();
  }
  function observeResult(target:MiBoConnection,epoch:number,request:number,view:MintBotView){
    if(!companion?.enabled()||connection!==target||epoch!==companionEpoch||quitting||
      state.state==="offline"||request<=observedRequest||!view.generation)return;
    observedRequest=request;
    if(observedGeneration!==view.generation){companion.clear();observedGeneration=view.generation;}
    const row=companionResults.observe(view);
    if(!row)return;
    const generation=view.generation, boundary={instanceId:target.instanceId,generation,sequence:view.sequence,
      replyToNotice:row.noticeId,topicId:row.replyTopic?.id};
    const source=view.target??{projectId:null};
    companion.receive({text:row.text.slice(0,360), reply:async(text,requestId)=>{
      const check=()=>{if(connection!==target||epoch!==companionEpoch||observedGeneration!==generation||!companion.enabled()||
        state.state==="offline"||quitting)throw new Error("MiBo connection changed");};
      check();
      const workspace=[BrowserWindow.getFocusedWindow(),...BrowserWindow.getAllWindows()].find(trustedWorkspace);
      const result=await sendChat({text,requestId,source,boundary,attachmentIds:[]},workspace?.webContents,check);
      if(result!=="accepted"&&result!=="recorded")throw new Error("MiBo did not accept the reply");
    }});
  }
  // Old hosts expose the appearance through profile/view, but do not advertise the scoped write.
  let legacyAppearance:MintBotStyle|undefined, appearanceRequest=0, lastAppearance=0;
  function observeLegacyAppearance(target:MiBoConnection|undefined,request:number,profile:unknown){
    if(!target || connection!==target || service?.appearanceStyle || request<=lastAppearance)return;
    const parsed=z.object({style:z.enum(MINTBOT_STYLES)}).safeParse(profile);
    if(!parsed.success)return;
    lastAppearance=request;
    if(parsed.data.style!==legacyAppearance){legacyAppearance=parsed.data.style;onEnabledChanged?.();}
  }
  function disconnect() {
    stopRecovery();serviceRecovery=undefined;restartRequest=undefined;eventsLost=false;detachBootWatch?.();localBootStatus=undefined;
    legacyAppearance=undefined;lastAppearance=0;
    actorFeed.reset();
    clearCompanion();
    updater?.close();updater=undefined;
    bridge=undefined;
    voiceDesktop?.close();
    ++lifecycle;
    ++connectAttempt;
    const dispose = socket;
    socket = undefined;
    connection = undefined;
    service = undefined;
    device?.close();
    device = undefined;
    dispose?.();
    state = disconnectedLink(configuration, localHost);
  }
  function stopLocal(after?: Promise<unknown>) {
    remoteAccess?.close();
    ++localHostGeneration;detachBootWatch?.();localBootStatus=undefined;
    const child = local;
    local = undefined;
    localHost = undefined;
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stopped = new Promise<void>(resolve => {
      // Node may omit "close" after the parent disconnects the startup IPC.
      const ended=()=>{child.off("exit",ended);child.off("close",ended);clearTimeout(timer);resolve();};
      child.once("exit",ended);child.once("close",ended);
    });
    stoppingLocal = stopped;
    void stopped.then(() => { if (stoppingLocal === stopped) stoppingLocal = undefined; });
    const end = () => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      timer = setTimeout(() => { if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL"); },miboWorkerStopMs+5000);
      timer.unref?.();
      if (!child.stdin.destroyed) child.stdin.end();
    };
    if (after) void after.then(end,end);
    else end();
  }
  function updateStatus() {
    if (!connection || quitting) return Promise.resolve();
    const target = connection;
    if (statusRead?.target===target) return statusRead.promise;
    const task = (async () => {
      try {
        const status = serviceStatus.parse(await rpcRequest(target.url, "/status", target.credential, undefined, target.certificate));
        if (target !== connection) return;
        if (status.instanceId !== target.instanceId || status.protocol !== miboProtocol) throw new Error("MiBo 实例身份或协议版本已变化。");
        const previousVersion=service?.hostRuntime?.version;
        const previousUpdateProtocol=service?.hostUpdateProtocol;
        const previousStyle=service?.appearanceStyle;
        service = status;
        serviceRecovery=undefined;
        rememberRecovery(target,status);
        if(previousStyle!==status.appearanceStyle)onEnabledChanged?.();
        const changed = previousVersion!==status.hostRuntime?.version || previousUpdateProtocol!==status.hostUpdateProtocol || state.state !== status.state || state.access?.manage !== status.access?.manage ||
          state.access?.projects !== status.access?.projects;
        const reconnected=state.state==="offline";
        state = { state: status.state, mode: configuration.target?.mode, instanceId: target.instanceId, address: target.url, access: status.access };
        syncUpdater(target,status,reconnected || previousVersion!==status.hostRuntime?.version);
        syncRecovery(target);
        if (changed || lastRecovery!==currentRecovery()) announce();
      } catch {
        if (target !== connection) return;
        const wentOffline=state.state!=="offline";
        if (wentOffline) {
          actorFeed.reset();
          state = { ...state, state: "offline" };
          clearCompanion();
        }
        syncRecovery(target);
        void refreshServiceRecovery(target);
        if(wentOffline||lastRecovery!==currentRecovery())announce();
      }
    })().finally(() => { if(statusRead?.promise===task)statusRead=undefined; });
    statusRead={target,promise:task};
    return task;
  }

  function confirmationWindow() {
    return [BrowserWindow.getFocusedWindow(), ...BrowserWindow.getAllWindows()]
      .find(candidate => trustedWorkspace(candidate) && candidate.isVisible() && !candidate.isMinimized());
  }

  function confirmProjectAccess(address: string, signal?: AbortSignal, requester?: () => BrowserWindow | undefined) {
    const owner = requester ? requester() : confirmationWindow();
    if (!trustedWorkspace(owner)) throw new Error("请先在目标设备上打开 EasyMint 窗口确认项目授权。");
    return confirmInWorkspace(owner, {
      title: "允许 MiBo 操作本机项目？",
      message: "允许查看本机已登记的项目、操作开发会话。电脑环境和文件权限单独设置。\n" + address,
      confirmText: "授权", cancelText: "取消", permissionConfirm: true,
    }, signal).then(accepted => accepted && (!requester || requester() === owner));
  }

  function checkedHostStatus(next: MiBoConnection, raw: unknown) {
    const status = serviceStatus.parse(raw);
    if (status.instanceId !== next.instanceId || status.protocol !== miboProtocol) throw new Error("MiBo 实例或协议版本不匹配。");
    return status;
  }

  async function connect(next: MiBoConnection, mode: "local" | "remote", persist: boolean, lan?: MiBoLanTarget) {
    requireEnabled();
    if (configuration.paused) throw new Error("MiBo 连接已暂停，请先启动连接。");
    const attempt = ++connectAttempt;
    const raw = await rpcRequest(next.url, "/status", next.credential, undefined, next.certificate);
    if (attempt !== connectAttempt) throw new Error("MiBo 连接目标已变化。");
    attachClient(next, checkedHostStatus(next, raw), mode, persist, lan);
  }

  async function selectRemote(instanceId:string,owner?:BrowserWindow){
    requireEnabled();
    const selected=configuration.target,epoch=lifecycle;
    const record=hostStore.withTarget(selected).remotes.find(row=>row.instanceId===instanceId);
    if(!record)throw new Error("找不到这台已配对的 MiBo。");
    const {sshId:_sshId,...next}=record;
    if(connection?.instanceId===instanceId&&state.state!=="offline"&&!configuration.paused)return {status:"done" as const};
    const raw=await rpcRequest(next.url,"/status",next.credential,undefined,next.certificate);
    const status=checkedHostStatus(next,raw);
    if(epoch!==lifecycle||selected!==configuration.target||owner&&!trustedWorkspace(owner))throw new Error("当前主机已变化，请重新选择。");
    attachClient(next,status,"remote",true);
    return {status:"done" as const};
  }

  function attachClient(next: MiBoConnection, status: z.output<typeof serviceStatus>, mode: "local" | "remote", persist: boolean, lan?: MiBoLanTarget) {
    requireEnabled();
    const nextDevice = miBoDevice(next, store, projects, agents,
      signal => confirmProjectAccess(next.url, signal), !!status.ownerId, payload=>connection===next && (voiceDesktop.performVoicePet(payload)||!!companion?.performPet?.(payload)));
    try {
      if (persist) save({ enabled: configuration.enabled, target: mode === "local" ? { mode, lan } : { ...next, mode } });
    } catch (error) {
      nextDevice.close();
      throw error;
    }
    disconnect();
    // Switching the desktop control connection must not terminate work on the embedded host.
    connection = next;
    service = status;
    rememberRecovery(next,status);
    onEnabledChanged?.();
    state = { state: status.state, mode, instanceId: next.instanceId, address: next.url, access: status.access };
    if(companion && !status.appearanceStyle) {
      const request=++appearanceRequest;
      void rpc("profile",[]).then(value=>observeLegacyAppearance(next,request,value)).catch(()=>{});
    }
    syncUpdater(next,status,true);
    device = nextDevice;
    if (eventCursor?.instanceId !== next.instanceId) eventCursor = { instanceId: next.instanceId, after: 0 };
    socket = watchMiBoEvents(next, (channel, value) => {
      if (connection !== next) return;
      if (channel === "mintbot:schedule-notice") {
        const recipient=[BrowserWindow.getFocusedWindow(),...BrowserWindow.getAllWindows()].find(trustedWorkspace);
        recipient?.webContents.send("schedule:notice",value);
      }
      else if (channel === "mintbot:settings-changed") void Promise.resolve(statusRead?.target===next?statusRead.promise:undefined).then(async () => {
        if (connection !== next) return;
        await updateStatus();
        if (connection === next) {
          announce(channel);
          announce();
        }
      });
      else {
        announce(channel, value);
        if (channel === "mintbot:companion-changed") actorFeed.accept(value);
        if (channel === "mintbot:changed" || channel === "mintbot:tasks-changed") actorFeed.changed();
        if (channel === "mintbot:changed") refreshBackgroundHistory();
        else if (channel === "mintbot:devices-changed") void Promise.resolve(statusRead?.target===next?statusRead.promise:undefined).then(() => {
          if (connection === next) return updateStatus();
        });
      }
    }, open => {
      if (connection !== next) return;
      const recovering=eventsLost||state.state==="offline";
      eventsLost=!open;
      if(!open)syncRecovery(next);
      actorFeed.reset();
      clearCompanion();
      // An in-flight read started during the outage cannot prove this socket's
      // recovery. Verify a fresh status for this exact host after it settles.
      const prior=open&&recovering&&statusRead?.target===next?statusRead.promise:undefined;
      void (prior?prior.then(()=>connection===next?updateStatus():undefined):updateStatus()).then(() => {
        if (connection !== next || !open || state.state==="offline") return;
        syncRecovery(next);
        void actorFeed.snapshot();
        // A fresh snapshot closes any gap left by the bounded event journal.
        announce("mintbot:settings-changed");
        announce();
        refreshBackgroundHistory();
      });
    }, group => {
      if (connection !== next || state.access?.manage!==true) return;
      const focused=BrowserWindow.getFocusedWindow();
      if (trustedWorkspace(focused)) focused.webContents.send("mintbot:group-traffic-alert",group);
      else {
        try {
          if (Notification.isSupported()) new Notification({
            title:t("mintbot.connections.groupTrafficNoticeTitle"),
            body:t("mintbot.connections.groupTrafficNoticeBody"),
          }).show();
        } catch { /* The private management overview retains the alert. */ }
      }
    }, eventCursor);
    announce();
    announce("mintbot:devices-changed");
  }

  function startLocal(stillRequested: () => boolean, lan?: MiBoLanTarget, tls?: Awaited<ReturnType<typeof miBoLanTls>>): Promise<MiBoConnection> {
    requireEnabled();
    if (!stillRequested()) return Promise.reject(new Error("MiBo 的本机主机启动已取消。"));
    if (stoppingLocal) return stoppingLocal.then(() => startLocal(stillRequested, lan, tls));
    if (starting) return starting;
    if (local && localHost) return Promise.resolve(localHost);
    const entry = path.join(__dirname, "mibo-host.cjs");
    if (!existsSync(entry)) return Promise.reject(new Error("当前 EM 安装包缺少 MiBo 运行件。"));
    const version = miBoBuildVersion;
    const args = [entry, "serve", "--root", home, "--bootstrap", "true", "--resources", getResourcesDir(), "--version", version];
    if (tls) args.push("--host", lan?.host ?? "127.0.0.1", "--port", String(lan?.port ?? 0), "--cert", tls.cert, "--key", tls.key);
    else args.push("--host", "127.0.0.1", "--port", "0");
    // Node's overload for an additional IPC fd loses the three explicit pipe types.
    const child = spawn(process.execPath, args,
      { env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" }, stdio: ["pipe", "pipe", "pipe", "ipc"], windowsHide: true }) as ChildProcessWithoutNullStreams;
    local = child;
    child.stdin.on("error",() => {});
    child.on("error",() => {});
    const ready = connectionData.extend({ miboReady: z.literal(true), url: z.string(), privatePort:z.int().min(1).max(65535).optional() });
    let errors = "";
    child.stderr.on("data", data => { errors = (errors + data.toString()).slice(-2500); });
    child.on("exit", () => {
      if (local !== child) return;
      remoteAccess?.close();
      local = undefined;
      localHost = undefined;
      if (configuration.target?.mode === "local") {
        disconnect();
        announce();
      }
    });
    // Use this child handle, not stdout (inherited by workers) or a pre-pair
    // network listener. Older entries need only send their original ready line.
    const startupMessage=(raw:unknown)=>{
      if(local!==child || !stillRequested() || quitting || !localBootStatus)return;
      const event=miBoColdStartEvent.safeParse(raw);
      if(event.success && localBootStatus!==event.data.state){localBootStatus=event.data.state;announce(null);}
    };
    function detach(){
      if(detachBootWatch!==detach)return;
      detachBootWatch=undefined;
      child.off("message",startupMessage);
      if(child.connected)child.disconnect();
    }
    detachBootWatch=detach;
    child.on("message",startupMessage);
    starting = new Promise<MiBoConnection>((resolve, reject) => {
      let buffered = "";
      // The supervisor can try the selected generation, drain it, then boot
      // the original installation. Do not preempt its own recovery decision.
      const timer = setTimeout(() => { done(new Error("启动 MiBo 超时。")); },miboLocalBootMs);
      const onError = (error: Error) => done(error);
      const onExit = () => done(new Error(errors.trim() || "MiBo 进程未能启动。"));
      function done(error?: Error, next?: MiBoConnection) {
        clearTimeout(timer);
        detach();
        child.stdout.off("data", output);
        child.stdout.resume();
        child.off("error", onError);
        child.off("exit", onExit);
        if (error) reject(error); else resolve(next!);
      }
      function output(chunk: Buffer) {
        buffered += chunk.toString("utf8");
        const lines = buffered.split(/\r?\n/u);
        buffered = lines.pop() ?? "";
        for (const line of lines) {
          try {
            const parsed = ready.safeParse(JSON.parse(line));
            if (parsed.success) {
              const { miboReady: _ready, privatePort, ...next } = parsed.data;
              const target = { ...next, certificate: tls?.certificate };
              if (local === child) {
                localHost = target;
                remoteAccess?.attach(target,privatePort);
              }
              done(undefined, target);
              return;
            }
          } catch { /* Other service start messages are not control records. */ }
        }
        if (buffered.length > 8192) buffered = buffered.slice(-8192);
      }
      child.once("error", onError);
      child.once("exit", onExit);
      child.stdout.on("data", output);
    }).finally(() => { starting = undefined; });
    return starting;
  }

  function launchLocal(persist: boolean, lan?: MiBoLanTarget) {
    requireEnabled();
    const target = configuration.target, owner = lifecycle, generation = localHostGeneration;
    const previouslyRunning=!!local;
    // Pausing a desktop connection does not cancel work on its configured local host.
    const stillRequested = () => configuration.enabled && !quitting && configuration.target === target &&
      generation === localHostGeneration && (target?.mode === "local" || owner === lifecycle);
    if(!launching)localBootStatus="starting";
    launching ??= (async () => {
      const remote = remoteAccess && hasRemote(home);
      const host = lan && resolveMiBoLanHost(lan.host);
      const reachableLan = lan && host ? { ...lan, host } : undefined;
      const tls = reachableLan || remote ? await miBoLanTls(localRoot, reachableLan?.host ?? "127.0.0.1") : undefined;
      const next = await startLocal(stillRequested, reachableLan, tls);
      if (!stillRequested() || next !== localHost) throw new Error("MiBo 的本机主机启动已取消。");
      const raw = await rpcRequest(next.url, "/status", next.credential, undefined, next.certificate);
      if (!stillRequested() || next !== localHost) throw new Error("MiBo 的本机主机启动已取消。");
      const status = checkedHostStatus(next, raw);
      // Keep the saved preference while offline. Commit a replacement only after /status succeeds.
      const updated = reachableLan && reachableLan.host !== lan?.host && new URL(next.url).hostname === reachableLan.host;
      const preference = updated ? reachableLan : lan;
      if (target?.mode === "local" && configuration.paused) {
        if (persist || updated) save({ ...configuration, target: { mode: "local", lan: preference } });
        state = disconnectedLink(configuration, next);
        announce();
      } else attachClient(next, status, "local", persist || !!updated, preference);
      return next.instanceId;
    })().catch(error => {
      if (stillRequested()){
        if(!previouslyRunning)stopLocal();
        if(!connection&&(!target||target.mode==="local"))localBootStatus="failed";
      }
      throw error;
    }).finally(() => {
      launching = undefined;
      if(localBootStatus!=="failed") localBootStatus=undefined;
      if(lastRecovery!==currentRecovery())announce();
    });
    announce();
    return launching;
  }

  async function pair(url: string, invite: string, certificate?: string, fingerprint?: string,
    remember?: (next: MiBoConnection) => void, instanceId?: string) {
    requireEnabled();
    const owner = lifecycle;
    const next = await connectMiBoInvitation({ url, invite, certificate, fingerprint, instanceId });
    try {
      if (owner !== lifecycle) throw new Error("MiBo 的本机连接已关闭。");
      remember?.(next);
      const raw=await rpcRequest(next.url,"/status",next.credential,undefined,next.certificate);
      if(owner!==lifecycle)throw new Error("MiBo 的本机连接已变化。");
      attachClient(next,checkedHostStatus(next,raw),"remote",true);
    } catch (error) {
      if (![...pendingDeployments.values()].includes(next)) await unlinkMiBoConnection(next).catch(() => {});
      throw error;
    }
  }

  const allowed = new Set<string>(miboChatMethods);
  function assertWindow(event: Electron.IpcMainInvokeEvent) {
    if (!isMiBoRenderer(event,renderer) || !isMiBoWorkspace(event.sender)) throw new Error("请通过 EasyMint 操作 MiBo。");
  }

  async function listDevices(instanceId?: string) {
    const target = setupConnection(instanceId);
    const rows = z.array(miBoDeviceInfo).parse(await rpcRequest(target.url, "/devices", target.credential, undefined, target.certificate));
    if (target !== connection) throw new Error("MiBo 实例已经切换，请刷新后再试。");
    return rows;
  }
  function canInviteDevice() {
    if (!connection || state.state === "offline" || loopback(new URL(connection.url).hostname)) return false;
    const target = configuration.target;
    return target?.mode !== "local" || !!target.lan && miBoLanAddresses(target.lan.host).includes(target.lan.host);
  }
  /** 向主机要一份一次性邀请（10 分钟、单次消费）。剪贴板与手机配对共用这一份。 */
  async function requestPairing(instanceId?: string): Promise<MiBoMobilePairing> {
    const target = setupConnection(instanceId);
    if (!canInviteDevice()) throw new Error("从其他设备连接前，请先开启局域网接入或配置可达的主机地址。");
    const invitation = z.object({ invite: z.string(), instanceId: z.uuid(), expiresAt: z.number() })
      .parse(await rpcRequest(target.url, "/invite", target.credential, {}, target.certificate));
    if (connection !== target) throw new Error("MiBo 实例已经切换，请刷新后再试。");
    if (invitation.instanceId !== target.instanceId) throw new Error("配对邀请来自另一台 MiBo 主机。");
    return miBoMobilePairing.parse({ url: target.url, invite: invitation.invite, instanceId: invitation.instanceId,
      ...(target.certificate ? { fingerprint: miBoFingerprint(target.certificate) } : {}), expiresAt: invitation.expiresAt });
  }
  async function inviteDevice(instanceId?: string) {
    const pairing = await requestPairing(instanceId);
    clipboard.writeText(JSON.stringify({ url: pairing.url, invite: pairing.invite, instanceId: pairing.instanceId, fingerprint: pairing.fingerprint }));
    return { status: "done" as const, expiresAt: pairing.expiresAt };
  }

  /**
   * 手机配对：先弹窗确认，确认后才签发邀请。
   *
   * 连接信息不经二维码传递——二维码只带桌面端的地址与端口（手机扫了连上来），
   * 邀请与证书指纹走已加密的 47778 通道，在用户点「允许」之后才下发。
   */
  const pendingMobilePairs = new Map<string, {
    request: MiBoMobilePairRequest;
    owner: BrowserWindow;
    settle: (pairing?: MiBoMobilePairing, error?: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }>();
  const MOBILE_PAIR_TTL_MS = 90_000;

  function announceMobilePairing(request?: MiBoMobilePairRequest) {
    announce("mintbot:mobile-pairing-request", request);
    announce("mintbot:mobile-pairing-changed");
  }
  function settleMobilePairing(requestId: string, pairing?: MiBoMobilePairing, error?: Error) {
    const pending = pendingMobilePairs.get(requestId);
    if (!pending) return false;
    pendingMobilePairs.delete(requestId);
    // 没被受理就撤掉节流记录：用户拒绝/超时后要能立刻重扫
    if (error) mobilePairRequestedAt.delete(pending.request.deviceId);
    clearTimeout(pending.timer);
    announceMobilePairing();
    pending.settle(pairing, error);
    return true;
  }
  function listPendingMobilePairs(owner?: BrowserWindow) {
    return [...pendingMobilePairs.values()].filter(entry => !owner || entry.owner === owner).map((pending) => pending.request);
  }
  /** 同一台设备的最小请求间隔：防连点/循环刷弹窗（同一设备的旧请求本来就会被结算掉）。 */
  const MOBILE_PAIR_MIN_INTERVAL_MS = 15_000;
  const mobilePairRequestedAt = new Map<string, number>();

  function requestMobilePairing(deviceId: string, deviceName: string): Promise<MiBoMobilePairing> {
    requireEnabled();
    if (!canInviteDevice()) return Promise.reject(new Error("从其他设备连接前，请先开启局域网接入或配置可达的主机地址。"));
    // 确认框挂在 MiBo 窗口上：窗口没开就当场失败，别让手机干等 90 秒
    const window = [BrowserWindow.getFocusedWindow(), ...BrowserWindow.getAllWindows()].find(trustedWorkspace);
    if (!window) return Promise.reject(new Error("请先在电脑上打开 EasyMint，再扫码连接。"));
    const now = Date.now();
    if (now - (mobilePairRequestedAt.get(deviceId) ?? 0) < MOBILE_PAIR_MIN_INTERVAL_MS) {
      return Promise.reject(new Error("配对请求过于频繁，请稍后再试。"));
    }
    // 走 setupConnection 而不是直接读 connection：它没连上时会给出「请先连接 MiBo」而不是空指针。
    const target = setupConnection();
    // 同一台设备连点扫码会堆出多个确认框：先把它的旧请求结算掉，用户只会看到最新那一个。
    // 放在写节流之前：结算旧请求会走 settle 的「失败清节流」分支，先写会被它删掉。
    for (const [id, pending] of pendingMobilePairs) {
      if (pending.request.deviceId === deviceId) settleMobilePairing(id, undefined, new Error("已发起新的配对请求。"));
    }
    mobilePairRequestedAt.set(deviceId, now);
    const requestId = randomUUID();
    const expiresAt = Date.now() + MOBILE_PAIR_TTL_MS;
    const request = miBoMobilePairRequest.parse({ requestId, deviceId, deviceName, host: target.url, expiresAt });
    return new Promise<MiBoMobilePairing>((resolve, reject) => {
      const timer = setTimeout(() => {
        settleMobilePairing(requestId, undefined, new Error("配对确认已超时，请在电脑上重新发起。"));
      }, MOBILE_PAIR_TTL_MS);
      const closed = () => settleMobilePairing(requestId, undefined, new Error("电脑上的 EasyMint 窗口已关闭，请重新发起。"));
      window.once("closed", closed);
      pendingMobilePairs.set(requestId, {
        request, timer, owner: window,
        settle: (pairing, error) => { window.off("closed", closed); if (error) reject(error); else resolve(pairing!); },
      });
      // 扫码后用户可能已经切回别的窗口：把 MiBo 窗口抬到前面，确认框才看得见
      if (window && !window.isDestroyed()) {
        // 最小化时只 show/focus 不会还原，用户看不到确认框
        if (window.isMinimized()) window.restore();
        window.show(); window.focus();
      }
      announceMobilePairing(request);
    });
  }
  /** 用户点「允许」：此刻才向主机要邀请，主机换了或掉线都在这里失败。 */
  async function acceptMobilePairing(requestId: string) {
    if (!pendingMobilePairs.has(requestId)) return false;
    try {
      settleMobilePairing(requestId, await requestPairing());
    } catch (error) {
      settleMobilePairing(requestId, undefined, error instanceof Error ? error : new Error(String(error)));
    }
    return true;
  }
  function rejectMobilePairing(requestId: string) {
    return settleMobilePairing(requestId, undefined, new Error("电脑端拒绝了这次配对。"));
  }
  const grantIdentity = connectionData.pick({ instanceId: true, deviceId: true });
  function localGrantIdentity() {
    if (connection) return connection;
    const target = configuration.target;
    if (target?.mode === "remote") return target;
    const file = path.join(home, "mibo-local-owner.json");
    if (target?.mode === "local" && existsSync(file)) return grantIdentity.parse(JSON.parse(readFileSync(file, "utf8")));
  }
  function setProjectManagement(target: z.output<typeof grantIdentity>, enabled: boolean) {
    if (device && connection) device.change(enabled);
    else miBoDeviceGrants(home, target.instanceId, target.deviceId).change(enabled);
    announce("mintbot:devices-changed");
  }
  async function rpc(method: string, args: unknown[], timeout?:number) {
    requireEnabled();
    if (!allowed.has(method)) throw new Error("未知的 MiBo 操作。");
    if (!connection) throw new Error("请让 Mint 配置 MiBo，或检查已保存的连接。");
    const target = connection, version = lifecycle;
    if (method === "send") {
      const { boundary } = z.object({ boundary: z.object({ instanceId: z.uuid().optional() }).optional() }).parse(args[0]);
      if (boundary?.instanceId && boundary.instanceId !== target.instanceId) {
        throw new Error("MiBo 实例已经切换，草稿已保留。");
      }
    }
    if (method === "add-attachments") {
      const files = z.array(z.object({ name: z.string(), type: z.string(), data: z.instanceof(ArrayBuffer), pastedText: z.literal(true).optional() })).parse(args[0]);
      checkAttachmentCount(files.length);
      for (const item of files) checkAttachmentSize(item.data.byteLength, attachmentFormat(item.name, item.type));
      args = [files.map(item => ({ ...item, data: Buffer.from(item.data).toString("base64") }))];
    }
    const value = await rpcRequest<unknown>(target.url, "/chat", target.credential, { method, args }, target.certificate, timeout);
    if (version !== lifecycle) throw new Error("MiBo 实例已经切换，请刷新后再试。");
    return value;
  }

  function syncOlderHistory(target: MiBoConnection) {
    if (!service?.historyPaging || backfilling === target) return;
    backfilling = target;
    void (async () => {
      while (connection === target && !quitting) {
        const edge = history.oldestPending(target.instanceId);
        if (!edge) break;
        const page = await rpc("history-page", [{ before: edge.ref, limit: 128 }]) as MintBotHistoryPage | null;
        if (connection !== target || quitting) break;
        if (history.oldestPending(target.instanceId)?.ref !== edge.ref) continue;
        if (!page || !history.prepend(target.instanceId, edge.ref, page)) break;
      }
    })().catch(() => {
      if (connection === target && !quitting) console.warn("[mibo] 未能同步较早的聊天记录");
    })
      .finally(() => { if (backfilling === target) backfilling = undefined; });
  }

  function recordHistory(target: MiBoConnection, request: number, snapshot: MintBotCachedHistory) {
    if (connection !== target || state.mode !== "remote" || quitting || request !== latestHistoryRequest) return;
    try {
      history.accept(target.instanceId, snapshot);
      syncOlderHistory(target);
    } catch { console.warn("[mibo] 未能保存本机聊天副本"); }
  }

  // Host drafts are device-scoped; two windows share that credential, not their composers.
  // Preserve legacy/unclaimed drafts in the primary workspace; a closed window's
  // staged files become recoverable there without deleting the user's files.
  const stagedOwners = new Map<string,Electron.WebContents>();
  const watchedDraftOwners = new WeakSet<Electron.WebContents>();
  let staging=0;
  async function stage(contents:Electron.WebContents,args:unknown[]){
    const host=connection?.instanceId;
    staging++;
    try{
      const rows=await rpc("add-attachments",args) as NonNullable<MintBotView["draftAttachments"]>;
      if (!contents.isDestroyed()) {
        if (!watchedDraftOwners.has(contents)) {
          watchedDraftOwners.add(contents);
          contents.once("destroyed",()=>{
            for(const [key,owner] of stagedOwners)if(owner===contents)stagedOwners.delete(key);
            if(!quitting)announce();
          });
        }
        for(const file of rows)stagedOwners.set(host+":"+file.id,contents);
      }
      return rows;
    }finally{staging--;if(!quitting)announce();}
  }
  async function synchronizedView(args: unknown[], contents:Electron.WebContents) {
    const target = connection;
    const request = ++latestHistoryRequest;
    const appearanceSeq=++appearanceRequest,seq=++resultRequest, epoch=companionEpoch;
    const view = await rpc("view", args) as MintBotView;
    observeLegacyAppearance(target,appearanceSeq,view.profile);
    if (target) {recordHistory(target, request, view);observeResult(target,epoch,seq,view);}
    return {...view,draftAttachments:view.draftAttachments?.filter(file=>{
      const owner=stagedOwners.get(target?.instanceId+":"+file.id);
      return owner ? owner===contents : !staging && isPrimaryMiBoWorkspace(contents);
    })};
  }

  function refreshBackgroundHistory(forceCompanion=false) {
    const target = connection;
    const watch=!!companion?.enabled();
    if (!target || quitting || !configuration.enabled || state.state === "offline" || (!watch&&state.mode!=="remote"))return;
    if (openViews.size&&!forceCompanion) return;
    if (backgroundHistory?.target === target) {
      backgroundHistory.refreshAgain = true;
      return;
    }
    const job = backgroundHistory = { target, refreshAgain: false };
    const request = ++latestHistoryRequest;
    const appearanceSeq=++appearanceRequest,epoch=companionEpoch, seq=++resultRequest;
    const read = !watch&&service?.historyPaging ? rpc("history-page", [{ limit: replicaPageSize }]) : rpc("view", [replicaPageSize]);
    void read.then(value => {
      if (value) {observeLegacyAppearance(target,appearanceSeq,(value as MintBotCachedHistory).profile);recordHistory(target, request, value as MintBotCachedHistory);if(watch)observeResult(target,epoch,seq,value as MintBotView);}
    }).catch(() => { /* The next host event or connection refresh will fetch again. */ }).finally(() => {
      if (backgroundHistory !== job) return;
      backgroundHistory = undefined;
      if (job.refreshAgain && connection === target) refreshBackgroundHistory(!!companion?.enabled());
    });
  }

  function discardClearedHistory(target: MiBoConnection, generation: string) {
    if (connection?.instanceId === target.instanceId) latestHistoryRequest++;
    try { history.remove(target.instanceId, generation); }
    catch { console.warn("[mibo] 未能清理本机聊天副本"); }
  }

  function shutDownDesktop(after?: Promise<unknown>) {
    disconnect();
    for (const release of openViews.values()) release();
    stopLocal(after);
    announce("mintbot:close-view");
    announce();
  }

  function saveEnabled(enabled: boolean) {
    const next = { ...configuration,enabled };
    try { save(next); }
    catch (error) {
      if (enabled) throw error;
      configuration = next;
      shutDownDesktop();
      throw new Error("MiBo 已在本次运行中关闭，关闭设置未能保存。", { cause: error });
    }
  }

  async function configure(value: unknown) {
    const { enabled, clear, instanceId, generation, revision } = miboConfigureInput.parse(value);
    if (!clear) {
      if (enabled === configuration.enabled) return;
      saveEnabled(enabled);
      if (enabled) { announce(); startConfigured(); }
      else shutDownDesktop();
      onEnabledChanged?.();
      return;
    }
    const target = connection;
    const canClear = configuration.enabled && target && generation && instanceId === target.instanceId;
    const change = {enabled:true,clear:true,generation,revision};
    if (enabled) {
      if (!canClear) throw new Error("请连接当前 MiBo 实例后清除历史。");
      await rpc("configure",[change]);
      voiceDesktop.close();
      discardClearedHistory(target, generation);
      return;
    }
    saveEnabled(false);
    // Clearing history is a separately confirmed server operation. Local disable
    // takes effect immediately, including when that operation cannot finish.
    const purge = canClear && rpcRequest(target.url,"/chat",target.credential,{method:"configure",args:[change]},target.certificate);
    shutDownDesktop(purge || undefined);
    if (!purge) throw new Error("MiBo 已关闭。历史已保留，请连接后清除。");
    await purge.catch(error => { throw new Error("MiBo 已关闭。历史清除结果待确认。", {cause:error}); });
    discardClearedHistory(target, generation);
  }

  // Use the selected, authenticated connection; a chat participant doesn't need
  // host-management permission just to use their own provider key and microphone.
  function voiceHost(){
    if(!configuration.enabled||quitting||!connection||state.state==="offline")return undefined;
    const endpoint=new URL(connection.url);
    return endpoint.protocol==="https:"||loopback(endpoint.hostname)?connection.instanceId:undefined;
  }
  const voiceDesktop=registerMiBoLiveDesktop({
    enableGuidance:true,
    isWorkspace:isMiBoWorkspace,
    notifyPresence:()=>announce("mintbot:voice-presence-changed"),
    assertWindow(event){assertWindow(event);},
    localHost:voiceHost,
    bindVoicePet(){
      const origin=connection;
      const allowed=()=>origin&&connection===origin&&state.access?.manage&&device?.online();
      const binding=allowed()?companion?.bindVoicePet?.():undefined;
      if(!binding)return;
      return {...binding,reserve(){
        const send=allowed()?binding.reserve():undefined;
        return send?plan=>!!allowed()&&send(plan):undefined;
      }};
    },
    localReady:()=>state.state==="connected",
    credentials:miBoLiveCredentials(home),
    view:async()=>{
      const current=await rpc("view",[1]) as MintBotView;
      if(current.supportsVoiceContinuation||!current.hasOlder)return current;
      const legacy=await rpc("view",[80]) as MintBotView;
      if(legacy.generation!==current.generation)throw new Error("MiBo 对话已切换。");
      return legacy;
    },
    seed:(generation,format)=>rpc("voice-alpha-history",[{kind:"seed",generation,...(format?{format}:{})}]) as Promise<import("./mibo-live-seed").LiveSeed>,
    store:async(record,host)=>{
      if(!host||voiceHost()!==host)throw new Error("MiBo 主机已切换或连接已断开。");
      return rpc("voice-alpha-history",[{kind:"store",record}]);
    },
    inputReceipt:(generation,id,requestId)=>rpc("voice-alpha-input",[{generation,id,requestId}]) as Promise<{accepted:true;imageCount:number}|null>,
    mode:async(host,event)=>{
      if(voiceHost()!==host)return false;
      return rpc("voice-alpha-mode",[event],1_000);
    },
    submit:(text,requestId,view,voicePetTicket,voiceHandoff)=>rpc("send",[{text,requestId,voicePetTicket,voiceHandoff,source:view.target??undefined,
      boundary:{generation:view.generation,sequence:view.sequence}}]),
    reply:(generation,requestId,wait)=>rpc("voice-alpha-reply",[{generation,requestId,...wait}],10_000) as Promise<import("../../shared/mibo-voice").MiBoVoiceReply|undefined>,
  });
  async function sendChat(raw:unknown,owner?:Electron.WebContents,stillCurrent?:()=>void) {
    const receipt=owner?voiceDesktop.trackTypedSend(owner,raw):undefined;
    if(!receipt)await voiceDesktop.reconcileIdle(raw);
    await receipt?.ready;
    stillCurrent?.();
    // The trusted desktop supplies a one-use capability, never the workspace payload.
    const input=z.record(z.string(),z.unknown()).parse(raw);
    const ticket=owner&&device?.online()?companion?.petTicket?.():undefined;
    delete input.petTicket;
    delete input.voicePetTicket;
    delete input.voiceHandoff;
    const result=await rpc("send",[ticket?{...input,petTicket:service?.petProtocol===2?{...ticket,protocol:2,...(service.petEmotions?{emotions:true,...(service.petProps?{props:true}:{})}:{})}:ticket}:input]);
    if(result==="accepted"||result==="recorded"){
      const sent=z.object({attachmentIds:z.array(z.uuid()).optional()}).safeParse(raw);
      if(sent.success)for(const id of sent.data.attachmentIds??[])stagedOwners.delete(connection?.instanceId+":"+id);
    }
    receipt?.accept(result);
    return result;
  }
  ipcMain.handle("mintbot:import-provider", async (event, instance, provider) => {
    assertWindow(event);
    if (!state.access?.manage) throw new Error("请从管理设备修改 MiBo 设置。");
    await controller.copyProvider(z.string().min(1).parse(provider), z.uuid().parse(instance));
  });
  for (const method of miboChatMethods) {
    if(method==="pet-direct"||method==="pet-throw")continue;
    ipcMain.handle("mintbot:" + method, async (event, ...args: unknown[]) => {
      assertWindow(event);
      if (method === "availability") {
        const local: MintBotAvailability = { enabled: configuration.enabled, generation: "", revision: 0, link: shownLink(), hostUpdate: hostUpdate() };
        if (args[0] !== "history" || !configuration.enabled || !connection || state.state === "offline") return local;
        const remote = await rpc(method,[]) as MintBotAvailability;
        return { ...local, generation: remote.generation,revision:remote.revision };
      }
      if (method === "configure") return configure(args[0]);
      if (method === "save-appearance") {
        if (!connection || state.state==="offline") throw new Error("MiBo 主机未连接，形象未保存。");
        const {style}=parseMiBoAppearance(args[0]);
        if(service?.appearanceStyle)return rpc(method,[{style}]);
        if(!state.access?.manage)throw new Error("当前 MiBo 主机不支持此设备同步修改形象，请在管理设备修改，或更新主机。");
        const target=connection,request=++appearanceRequest;
        const saved=z.object({style:z.enum(MINTBOT_STYLES)}).parse(await rpc("save-profile",[{preferences:{style}}]));
        observeLegacyAppearance(target,request,saved);return saved.style;
      }
      if (method === "unread" && (!connection || state.state === "offline")) return 0;
      if (method === "profile") {
        if (!connection || state.state==="offline") {
          if(configuration.target?.mode==="remote"){
            const cached=history.read(configuration.target.instanceId,1)?.profile;
            if(cached)return cached;
          }
          return mintBotProfileStore(localRoot).profile();
        }
        const target=connection,request=++appearanceRequest,value=await rpc(method,args);
        observeLegacyAppearance(target,request,value);return value;
      }
      if (method === "companion-state" && (!connection || state.state === "offline")) return { generation: "", phase: "idle" };
      if (method === "view") return synchronizedView(args,event.sender);
      if (method === "add-attachments")return stage(event.sender,args);
      if (method === "open-delivery") {
        const selected=connection;
        if(!selected) throw new Error("MiBo 尚未连接。");
        let archived:{id:string;name:string;size:number;sha256:string}|undefined;
        try {archived=deliveryReceipt.parse(await rpc("delivery-info",args));}
        catch { /* Older generated text files still use their original receipt. */ }
        if(archived){
          const target=await dialog.showSaveDialog(senderWindow(event),{defaultPath:path.basename(archived.name)});
          if(!target.canceled&&target.filePath) await savedDownloads.save(target.filePath,file=>downloadMiBoFile(selected,archived,file));
          return;
        }
        const file = z.object({ name: z.string(), base64: z.string() }).parse(await rpc(method, args));
        const target = await dialog.showSaveDialog(senderWindow(event), { defaultPath: path.basename(file.name) });
        if (!target.canceled && target.filePath) (await import("node:fs")).writeFileSync(target.filePath, Buffer.from(file.base64, "base64"));
        return;
      }
      if (method === "image-settings" || method === "save-image-settings" || (method === "save-providers" && args[1] !== undefined)) {
        setupConnection(z.uuid().parse(args[1]));
        if (method !== "save-providers" && service && !service.imageSettings) {
          if (method === "image-settings") return null;
          throw new Error("MIBO_IMAGE_UNSUPPORTED");
        }
        return rpc(method, [args[0]]);
      }
      if (method === "plugins" || method === "save-host-web-settings" || (method !== "host-connections" && miboConnectionMethods.some(entry => entry === method))) {
        const target = z.object({ instanceId: z.uuid() }).safeParse(args[0]);
        if (!target.success) throw new Error("未指定目标 MiBo 主机。");
        setupConnection(target.data.instanceId);
        return rpc(method, args, 15_000);
      }
      if(method==="pet-packs"){
        setupConnection(z.uuid().parse(args[1]));
        if(!state.access?.manage||state.state==="offline")throw new Error("请连接 MiBo 管理设备。");
        return rpc(method,[args[0]]);
      }
      if(method==="save-persona-settings"||method==="save-role-settings"||method==="role-settings"||method==="preview-persona"){
        const count=method==="role-settings"?0:1;
        if(args[count]!==undefined)setupConnection(z.uuid().parse(args[count]));
        return rpc(method,args.slice(0,count));
      }
      if(method==="reset-personalization"){
        const id=z.uuid().parse(args[0]),target=setupConnection(id);
        if(state.access?.manage!==true||target!==connection||state.state==="offline")
          throw new Error("请连接当前 MiBo 的管理设备。");
        return z.object({reset:z.literal(true)}).strict().parse(await rpc(method,[],15_000));
      }
      if(method==="persona-settings"&&args[0]!==undefined){
        const selected=connection,expected=z.uuid().parse(args[0]);
        const check=()=>{
          if(!selected||selected!==connection||selected.instanceId!==expected||state.state==="offline"||state.access?.manage!==true)
            throw new Error("请在当前 MiBo 管理设备的主聊天中操作");
        };
        check();
        const result=await rpc(method,[]);
        check();
        return result;
      }
      if(method==="paper"||method==="plugin-runtime"){
        const current=connection;
        if(!current || state.state==="offline" || current.instanceId!==args[1] || current.deviceId!==args[2])
          throw new Error("MiBo 配对已切换，请重新打开。");
        const result=await rpc(method,[args[0]],method==="plugin-runtime"?180_000:undefined);
        if(connection!==current)throw new Error("MiBo 配对已切换。");
        return result;
      }
      if(method==="mutate-todo"&&args[1]!==undefined){
        if(!connection||connection.instanceId!==z.uuid().parse(args[1])||state.state==="offline")throw new Error("MiBo 主机已断开或切换，请刷新后再试。");
        return rpc(method,[args[0]]);
      }
      if(method==="send")return sendChat(args[0],event.sender);
      const result=await rpc(method,args);
      if(method==="remove-attachment")stagedOwners.delete(connection?.instanceId+":"+String(args[0]));
      return result;
    });
  }
  // Reuse the isolated em-asset page protocol. A cached offline page also needs
  // a live lease tied to the current pairing, never a file URL or preload API.
  ipcMain.handle("mintbot:plugin-frame", async (event, raw:unknown, digest:unknown, instance:unknown, device:unknown) => {
    assertWindow(event);
    const valid=()=>{
      const current=shownLink();
      return configuration.enabled && current.instanceId===instance && current.deviceId===device && current.state!=="unconfigured";
    };
    if(!desktopPreview||!instance||!device||!valid())throw Error("MiBo 配对已切换，请重新打开。");
    const html=z.string().min(1).parse(raw);
    if(createHash("sha256").update(html).digest("hex")!==digest)throw Error("插件资源校验失败。");
    const {previewMiBoDelivery}=await desktopPreview();
    return previewMiBoDelivery(event.sender,"plugin.html",async target=>{
      await (await import("node:fs/promises")).writeFile(target,html,{flag:"wx",mode:0o600});
    },valid);
  });
  ipcMain.handle("mintbot:preview-delivery", async (event, raw:unknown, browser?:unknown) => {
    assertWindow(event);
    if(!desktopPreview)throw new Error("文件预览仅在桌面客户端提供。");
    const {previewMiBoDelivery}=await desktopPreview();
    const id=z.uuid().parse(raw), selected=connection;
    if(!selected)throw new Error("MiBo 尚未连接。");
    let archived:{id:string;name:string;size:number;sha256:string}|undefined;
    try {archived=deliveryReceipt.parse(await rpc("delivery-info",[id]));}
    catch { /* Older receipts still require the authenticated open-delivery RPC. */ }
    const valid=()=>connection===selected && state.state!=="offline";
    if(archived && archived.size>maxMiBoInlineBytes) throw new Error("文件较大，请使用保存按钮下载原件。");
    if(archived)return previewMiBoDelivery(event.sender,archived.name,target=>downloadMiBoFile(selected,archived!,target),valid,browser===true);
    const file=z.object({name:z.string(),base64:z.string().max(28*1024*1024)}).parse(await rpc("open-delivery",[id]));
    const bytes=Buffer.from(file.base64,"base64");
    if(bytes.length>maxMiBoInlineBytes)throw new Error("文件较大，请使用保存按钮下载原件。");
    return previewMiBoDelivery(event.sender,file.name,async target=>{await (await import("node:fs/promises")).writeFile(target,bytes,{flag:"wx"});},valid,browser===true);
  });
  ipcMain.handle("mintbot:release-delivery-preview", async (event,raw:unknown)=>{
    assertWindow(event);
    if(!desktopPreview)throw new Error("文件预览仅在桌面客户端提供。");
    return (await desktopPreview()).releaseMiBoDeliveryPreview(event.sender.id,z.string().parse(raw));
  });
  ipcMain.handle("mintbot:cached-history", (event, instanceId: unknown, raw: unknown) => {
    assertWindow(event);
    const limit = historyLimit.parse(raw) ?? replicaPageSize;
    const target = configuration.target;
    if (!configuration.enabled || target?.mode !== "remote" || target.instanceId !== instanceId) return;
    try { return history.read(target.instanceId, limit); }
    catch { console.warn("[mibo] 未能读取本机聊天副本"); }
  });
  ipcMain.handle("mintbot:recognize-connection-image", async (event, raw: unknown) => {
    assertWindow(event);
    const rows = await recognizeConnectionImage(raw);
    assertWindow(event);
    return rows;
  });
  ipcMain.handle("mintbot:pick-attachments", async (event, raw: unknown) => {
    assertWindow(event);
    const kind = z.enum(["image", "file"]).parse(raw);
    const selected = await dialog.showOpenDialog(senderWindow(event), { properties: ["openFile", "multiSelections"],
      filters: [{ name: kind === "image" ? "Images" : "Documents", extensions: kind === "image" ? imageExtensions : [...textExtensions, "xlsx"] }] });
    if (selected.canceled) return [];
    checkAttachmentCount(selected.filePaths.length);
    const fs = await import("node:fs");
    const uploads: MintBotUpload[] = [];
    for (const file of selected.filePaths) {
      checkAttachmentSize(fs.statSync(file).size, attachmentFormat(file, "", kind));
      uploads.push({ name: path.basename(file), type: "", data: Uint8Array.from(fs.readFileSync(file)).buffer });
    }
    assertWindow(event);
    return stage(event.sender, [uploads]);
  });

  ipcMain.handle("mintbot:devices", event => {
    assertWindow(event);
    return listDevices();
  });
  // 手机端配对：命令挂起到用户在桌面端点「允许」，所以这里只提供待确认清单与两个决定。
  // The phone receives a one-time invitation only after the selected workspace confirms.
  ipcMain.handle("mintbot:mobile-pairing-target", (event) => {
    assertWindow(event);
    const settings = store.getSettings();
    return {
      hosts: miBoLanAddresses(),
      port: remoteTerminal?.listeningPortNumber() || settings.mobileAppPort || 47_778,
      enabled: settings.mobileAppEnabled !== false && !!remoteTerminal?.isRunning(),
    };
  });
  ipcMain.handle("mintbot:mobile-pairing-pending", (event) => {
    assertWindow(event);
    return listPendingMobilePairs(senderWindow(event));
  });
  ipcMain.handle("mintbot:mobile-pairing-accept", async (event, raw: unknown) => {
    assertWindow(event);
    const id = z.uuid().parse(raw);
    return { ok: pendingMobilePairs.get(id)?.owner === senderWindow(event) && await acceptMobilePairing(id) };
  });
  ipcMain.handle("mintbot:mobile-pairing-reject", (event, raw: unknown) => {
    assertWindow(event);
    const id = z.uuid().parse(raw);
    return { ok: pendingMobilePairs.get(id)?.owner === senderWindow(event) && rejectMobilePairing(id) };
  });
  // Narrow bridge to the existing managed capability. Do not expose a generic
  // host configuration writer, or infer success from a local switch position.
  ipcMain.handle("mintbot:background-personalization",async(event,raw:unknown)=>{
    assertWindow(event);
    requireEnabled();
    const input=z.object({instanceId:z.uuid(),enabled:z.union([z.boolean(),z.object({memory:z.boolean()}).strict()]).optional()}).strict().parse(raw);
    const target=setupConnection(input.instanceId);
    const check=()=>{
      if(connection!==target||state.state==="offline"||state.access?.manage!==true)
        throw new Error("请在当前 MiBo 管理设备上操作");
    };
    check();
    const change=typeof input.enabled==="boolean"?{"memory-maintenance":input.enabled}:input.enabled;
    const patch=change?{capabilities:change}:{};
    const result=await rpcRequest(target.url,"/config",target.credential,patch,target.certificate);
    check();
    const {capabilities,maintenance:usage}=z.object({
      capabilities:z.array(z.object({id:z.string(),configured:z.boolean(),enabled:z.boolean(),dailyRequests:z.number().int().positive().optional()})),
      maintenance:z.object({pending:z.number().int().nonnegative(),calls:z.number().int().nonnegative(),failed:z.boolean()}).optional(),
    }).parse(result);
    const maintenance=capabilities.find(row=>row.id==="memory-maintenance");
    const memory=capabilities.find(row=>row.id==="memory");
    if(!maintenance||!memory||typeof input.enabled==="boolean"&&maintenance.configured!==input.enabled||
        typeof input.enabled==="object"&&memory.configured!==input.enabled.memory)
      throw new Error("未能核实记忆设置");
    if(input.enabled!==undefined){
      await updateStatus();
      check();
    }
    return {configured:maintenance.configured,enabled:maintenance.enabled,memoryEnabled:memory.enabled,dailyRequests:maintenance.dailyRequests,usage};
  });
  ipcMain.handle("mintbot:device-settings", async (event, raw: unknown): Promise<MiBoDeviceSettingsResult> => {
    assertWindow(event);
    const input = miBoDeviceSettingsAction.parse(raw);
    if(input.action==="ssh-config")return {ssh:await sshSettings.execute(input.request)};
    requireEnabled();
    switch (input.action) {
      case "check-host-update": if(updater)await updater.refresh();else await updateStatus();return {status:"done"};
      case "update-host": return upgradeHost(senderWindow(event),input.instanceId,input.version);
      case "restart-service": {
        const target=recoveryTarget(),epoch=lifecycle;
        if(!target||input.instanceId!==target.instanceId||restartRequest)throw new Error(t("mibo.service.restartUnavailable"));
        await refreshServiceRecovery(target);
        if(epoch!==lifecycle||target!==recoveryTarget()||restartRequest||!canRestartService())
          throw new Error(t("mibo.service.restartUnavailable"));
        restartRequest=target;
        try {
          const result=await rpcRequest(target.url,miBoHostRecoveryRestartPath,target.credential,
            {instanceId:target.instanceId},target.certificate,miboWorkerReadyMs+miboWorkerStopMs+10_000);
          if(result!==true)throw new Error(t("mibo.service.restartUnconfirmed"));
          if(target.instanceId!==state.instanceId||configuration.paused)throw new Error(t("mibo.service.restartUnconfirmed"));
          // A pre-restart status request or socket can still report the outage.
          // Attach a fresh client so late callbacks cannot undo this recovery.
          const attempt=++connectAttempt;
          const current=()=>epoch===lifecycle && attempt===connectAttempt && target===recoveryTarget()
            && !quitting && configuration.enabled && !configuration.paused;
          for(let retry=0;retry<4 && current();retry++){
            if(retry)await delay(250*retry);
            if(!current())break;
            let raw:unknown;
            try {raw=await rpcRequest(target.url,"/status",target.credential,undefined,target.certificate,3000);}
            catch {continue;}
            if(!current())break;
            const ready=checkedHostStatus(target,raw);
            attachClient({...target},ready,configuration.target?.mode??"remote",false);
            announce("mintbot:settings-changed");
            refreshBackgroundHistory();
            return {status:"done"};
          }
          throw new Error(t("mibo.service.restartUnconfirmed"));
        }finally{
          if(restartRequest===target)restartRequest=undefined;
          if(target===recoveryTarget()&&state.state==="offline")await refreshServiceRecovery(target);
        }
      }
      case "restart-guard": {
        const target=setupConnection(input.instanceId);
        const epoch=lifecycle;
        await updateStatus();
        if(connection!==target || lifecycle!==epoch || !canRestartGuard())
          throw new Error(t("mibo.guard.restartUnavailable"));
        try {
          const restarted=await rpcRequest(target.url,"/host-update/restart-guard",target.credential,
            {instanceId:target.instanceId},target.certificate,12_000,target.deviceCredential);
          if(restarted!==true)throw new Error();
        } catch { throw new Error(t("mibo.guard.restartUnconfirmed")); }
        finally {if(connection===target&&lifecycle===epoch)await updateStatus();}
        return {status:"done"};
      }
      case "connection": {
        if (connection && state.state !== "offline") await updateStatus();
        if (state.state==="offline")await refreshServiceRecovery();
        const target = configuration.target;
        const identity = localGrantIdentity();
        const grant = identity && miBoDeviceGrants(home, identity.instanceId, identity.deviceId);
        const localProjects = identity && grant && { instanceId: identity.instanceId, deviceId: identity.deviceId,
          enabled: grant.read(), commandsEnabled: grant.commands(), filesEnabled: grant.readFiles(), fileFolders:grant.fileFolders(), writeDocuments: !!grant.documentGrant() };
        return { connection: shownLink(), hostUpdate: hostUpdate(), canInvite: canInviteDevice(), localProjects, savedHosts:savedHosts(), ...(canRestartGuard()?{canRestartGuard:true as const}:{}), ...(target?.mode === "local"
          ? { lan: { host: target.lan?.host, addresses: miBoLanAddresses(target.lan?.host) }, remoteAccess:remoteAccess?.snapshot } : {}) };
      }
      case "select-host": {
        if(input.instanceId)return selectRemote(input.instanceId,senderWindow(event));
        if(configuration.target?.mode==="local"&&configuration.paused)await setConnectionPaused(false);
        else await configureLocal();
        announce("mintbot:devices-changed");
        break;
      }
      case "set-paused": {
        await setConnectionPaused(input.paused);
        break;
      }
      case "set-remote-access": {
        const authorized=()=>configuration.target?.mode==="local" && setupConnection(input.instanceId).deviceId===localHost?.deviceId && state.access?.manage;
        if(!remoteAccess || !authorized())throw Error("仅本机管理设备可以修改远程访问。");
        const before=configuration.target;
        const openLan=input.enabled && !remoteAccess.snapshot.enabled && before?.mode==="local" && !before.lan;
        if(openLan){
          const addresses=[...new Set(miBoLanAddresses())];
          const host=input.host ?? (addresses.length===1 ? addresses[0] : undefined);
          if(!host || !addresses.includes(host))throw Error("请选择这台设备的局域网地址。");
          await configureLocalNetwork(host);
          if(!authorized())throw Error("当前主机已切换，请刷新后再试。");
        }
        const prepared=configuration.target;
        try{
          await remoteAccess.set(input.instanceId,input.enabled);
        }catch(error){
          // Only undo LAN access that this action opened on this same host.
          if(openLan && configuration.target===prepared && authorized() && !hasRemote(home))
            await configureLocalNetwork(null);
          throw error;
        }
        announce("mintbot:devices-changed");
        break;
      }
      case "set-lan": {
        await configureLocalNetwork(input.host);
        break;
      }
      case "pair": {
        let pairing: z.infer<typeof miBoPairingInput>;
        try { pairing = miBoPairingInput.parse(JSON.parse(input.information)); }
        catch { throw new Error("请粘贴完整的 MiBo 配对信息。"); }
        const previous = configuration.target;
        if (connection && connection.url === parseMiBoAddress(pairing.url).origin &&
          (!pairing.instanceId || pairing.instanceId === connection.instanceId) &&
          (!pairing.fingerprint || connection.certificate && miBoFingerprint(connection.certificate) === pairing.fingerprint.replaceAll(":", "").toLowerCase())) {
          await updateStatus();
          if (configuration.target === previous && state.state !== "offline") return { status: "done" };
        }
        if (previous) {
          const message=parseMiBoAddress(pairing.url).origin;
          if (!await confirmInWorkspace(senderWindow(event), { title: "连接到另一台 MiBo 主机？",
            message, confirmText: "连接", cancelText: "取消" })) return { status: "declined" };
          assertWindow(event);
          if (configuration.target !== previous) throw new Error("当前主机已切换，请刷新后再试。");
        }
        await pair(pairing.url, pairing.invite, pairing.certificate, pairing.fingerprint, undefined, pairing.instanceId);
        break;
      }
      case "invite": return inviteDevice();
      case "disconnect": {
        const target = configuration.target;
        if (!target) throw new Error("当前设备没有连到 Bot 主机。");
        if (localGrantIdentity()?.deviceId !== input.deviceId) throw new Error("只能断开当前设备的连接。");
        if (target.mode === "local") {
          await setConnectionPaused(true);
          break;
        }
        if (!await confirmInWorkspace(senderWindow(event), { title: "断开这台设备的连接？",
          message: "下次连接此 MiBo 主机时需要重新配对。", confirmText: "断开连接", cancelText: "取消", danger: true })) return { status: "declined" };
        assertWindow(event);
        if (configuration.target !== target || localGrantIdentity()?.deviceId !== input.deviceId)
          throw new Error("当前设备或主机已切换，请刷新后再试。");
        await disconnectCurrentDevice(target);
        break;
      }
      case "manage-device": {
        const sameDevice = () => {
          const target=localGrantIdentity();
          if(!target || target.instanceId!==input.instanceId || target.deviceId!==input.deviceId) throw new Error("本机配对已变化，请刷新设备设置。");
          return miBoDeviceGrants(home,target.instanceId,target.deviceId);
        };
        let grant=sameDevice();
        if (input.enabled) {
          if (grant.commands()) break;
          const accepted = await confirmInWorkspace(senderWindow(event), {
            title: "允许 MiBo 操作这台电脑？",
            message: "允许 MiBo 通过 EasyMint 标准沙箱执行终端命令、读取电脑环境与性能、查找和传回桌面、下载、文档及原已选目录中的文件，并在文档/MiBo 保存文档。命令能读取普通文件、修改选作工作区的目录，联网受沙箱策略限制，输出将返回 MiBo。项目管理权限单独设置。",
            confirmText: "允许", cancelText: "取消", permissionConfirm: true,
          });
          if (!accepted) return { status: "declined" };
          assertWindow(event);
          grant = sameDevice();
        }
        if (device && connection) device.changeDevice(input.enabled);
        else grant.changeDevice(input.enabled);
        announce("mintbot:devices-changed");
        break;
      }
      case "manage-projects": {
        const target = localGrantIdentity();
        if (!target || target.instanceId !== input.instanceId || target.deviceId !== input.deviceId) throw new Error("本机配对已变化，请刷新项目授权。");
        setProjectManagement(target, input.enabled);
        break;
      }
    }
    return { status: "done" };
  });
  ipcMain.handle("mintbot:open-setup-chat", (event, raw: unknown) => {
    assertWindow(event);
    const prompt = z.string().trim().min(1).parse(raw);
    event.sender.send("mintbot:setup-prompt", prompt);
  });
  ipcMain.handle("mintbot:open", (event, _sessionId, settings) => {
    assertWindow(event);
    if (!configuration.enabled) return;
    if (settings !== true && !openViews.has(event.sender)) {
      const contents=event.sender;
      const release=()=>{openViews.delete(contents); contents.off("destroyed",release); contents.off("did-navigate",release); contents.off("render-process-gone",release); refreshBackgroundHistory();};
      openViews.set(contents,release);
      contents.once("destroyed",release); contents.once("did-navigate",release); contents.once("render-process-gone",release);
    }
    event.sender.send(settings === true ? "mintbot:open-settings" : "mintbot:open-view");
  });

  function publicReceipt(record:MiBoDeployment):DeploymentReceipt {
    const {server,certificate:_certificate,...progress}=record;
    return {...progress,target:server.host,platform:server.platform};
  }
  function reportDeployment(record:MiBoDeployment):SetupReceipt {
    const receipt=publicReceipt(record);
    return record.instanceId && record.instanceId===state.instanceId ? {...status(),deployment:receipt} : {deployment:receipt};
  }
  function status() {
    const receipt=deployment && (deployment.instanceId && deployment.instanceId===state.instanceId || state.state==="unconfigured") ? publicReceipt(deployment):undefined;
    return { connection: shownLink(), service, deployment: receipt, deployments:[...deployments.values()].map(publicReceipt),
      deviceOnline: device?.online() ?? false, capabilities: service?.capabilities ?? Object.entries(miboCapabilities).map(([id, item]) => ({
        id, ...item, configured: defaultMiBoCapabilities[id as keyof typeof defaultMiBoCapabilities],
      })), lanAddresses: miBoLanAddresses(), keyLocation: service?.authPath };
  }

  async function configureLocal(requestedLan?: MiBoLanTarget | null) {
    await launching?.catch(() => {});
    if(requestedLan===undefined&&configuration.target?.mode==="local"&&configuration.paused){
      await setConnectionPaused(false);
      if(localHost)return localHost.instanceId;
    }
    return switchLocalNetwork(requestedLan);
  }

  async function configureLocalNetwork(host: string | null) {
    await launching?.catch(() => {});
    const target = configuration.target;
    if (target?.mode !== "local") throw new Error("当前连接不由这台 EM 托管。");
    if (connection && state.state !== "offline") await updateStatus();
    if (target !== configuration.target) throw new Error("当前主机已切换，请刷新后再试。");
    if (state.access?.manage === false) throw new Error("请从管理设备调整 MiBo 接入设置。");
    return switchLocalNetwork(host ? { host, port: target.lan?.port ?? defaultMiBoLanPort } : null);
  }

  async function switchLocalNetwork(requestedLan?: MiBoLanTarget | null) {
    requireEnabled();
    const target = configuration.target;
    const savedLan = target?.mode === "local" ? target.lan : hostStore.withTarget(target).local?.lan;
    const lan = requestedLan === undefined ? savedLan : requestedLan ?? undefined;
    if (requestedLan && !miBoLanAddresses(requestedLan.host).includes(requestedLan.host)) throw new Error("请选择这台设备的局域网地址。");
    if ((connection || configuration.paused) && localHost && target?.mode === "local" &&
      target.lan?.host === lan?.host && target.lan?.port === lan?.port &&
      (!lan || new URL(localHost.url).hostname === (resolveMiBoLanHost(lan.host) ?? "127.0.0.1"))) return localHost.instanceId;
    if(local&&target?.mode!=="local"&&(savedLan?.host!==lan?.host||savedLan?.port!==lan?.port))
      throw new Error("请先切回本机 MiBo，再修改它的局域网接入设置。");
    if(target?.mode==="local"){
      disconnect();
      stopLocal();
    }
    try {
      return await launchLocal(true, lan);
    } catch (error) {
      startConfigured();
      throw error;
    }
  }

  function providerFiles() {
    if (configuration.target?.mode === "remote") return { authPath: service?.authPath, modelsPath: service?.modelsPath };
    return { authPath: path.join(localRoot, "agent", "auth.json"), modelsPath: path.join(localRoot, "agent", "models.json") };
  }

  function canCopyProvider(target = connection) {
    return configuration.target?.mode !== "remote" || target?.url.startsWith("https://") === true;
  }

  async function providerOptions(instanceId?: string) {
    const target = instanceId ? setupConnection(instanceId) : connection;
    const source = canCopyProvider(target) ? await getNativeConfig(store) : undefined;
    const { providers, defaultProvider } = source?.providersForCopy() ?? { providers: [], defaultProvider: null };
    const choices = [{ action: "new_provider", label: "新配置" }];
    if (providers.length) choices.unshift({ action: "copy_provider", label: "从 EasyMint 导入" });
    let firstChoiceFor: string | undefined;
    if (target && providers.length) {
      await updateStatus();
      const configured = service?.providerConfigured || service?.state === "connected";
      if (connection === target && state.state !== "offline" && !configured) firstChoiceFor = target.instanceId;
    }
    if (instanceId) setupConnection(instanceId);
    const destination = configuration.target?.mode === "remote" ? connection?.url : undefined;
    return { choices, providers, defaultProvider, firstChoiceFor, destination, instanceId: connection?.instanceId, ...providerFiles() };
  }

  function deploymentFor(id: string) {
    const record=deployments.get(id);
    if (!record) throw new Error("找不到该次 MiBo 部署。请先查看部署状态。");
    return record;
  }

  function setupConnection(instanceId?: string) {
    if (!connection) throw new Error("请先连接 MiBo。");
    if (instanceId && connection.instanceId !== instanceId) throw new Error("当前 EM 连接的 MiBo 与指定实例不符。");
    return connection;
  }

  function setupInstance(setupId?: string, instanceId?: string) {
    if (!setupId) return setupConnection(instanceId).instanceId;
    const record = deploymentFor(setupId);
    if (record.state !== "connected" || !record.instanceId) {
      throw new Error("该次部署尚未与当前 EM 配对。请先连接目标 MiBo，再通过 EM 修改它的设置。");
    }
    if (instanceId && instanceId !== record.instanceId) throw new Error("指定的实例与该次 MiBo 部署不符。");
    return setupConnection(record.instanceId).instanceId;
  }

  function persistDeployment(record: MiBoDeployment) {
    try {
      deployments.set(record.id,record);
      if(record===deployment)saveMiBoDeployment(home,record);
      saveMiBoDeployments(home,deployments.values());
    }
    catch {
      record.error ??= "无法保存 MiBo 部署记录。重开 EasyMint 前请核对目标机的服务状态。";
      console.warn("[mibo] 无法保存部署记录");
    }
  }

  async function connectDeployment(record: MiBoDeployment, requested: DeploymentAddress = {}) {
    requireEnabled();
    if (record.state === "running") throw new Error("MiBo 仍在安装，请先查看安装回执。");
    if (pairingDeployment) throw new Error("MiBo 正在配对，请先查看当前状态。");
    if(requested.instanceId&&record.instanceId&&requested.instanceId!==record.instanceId)throw new Error("指定的实例与该次 MiBo 部署不符。");
    const rawAddress = requested.url ?? record.address;
    if (!rawAddress) throw new Error("请提供当前 EM 可访问的目标 MiBo 服务地址。");
    const address = parseMiBoAddress(rawAddress).origin;
    const pending = pendingDeployments.get(record.id);
    if ((pending && parseMiBoAddress(pending.url).origin !== address) ||
        (record.server.platform === "windows" && record.address && parseMiBoAddress(record.address).origin !== address)) {
      throw new Error("请使用该次部署的 MiBo 服务地址继续配对。");
    }
    if (!requested.certificate && !requested.fingerprint && record.instanceId && connection?.instanceId === record.instanceId &&
        state.state !== "offline" && parseMiBoAddress(connection.url).origin === address) {
      record.state = "connected";
      pendingDeployments.delete(record.id);
      if(record.sshId&&record.instanceId)hostStore.bind(record.instanceId,record.sshId,configuration.target);
      delete record.error;
      persistDeployment(record);
      return;
    }
    const certificate = requested.certificate ?? (record.address === address ? record.certificate : undefined);
    if(!pending&&!requested.certificate&&!requested.fingerprint&&record.instanceId&&
       hostStore.withTarget(configuration.target).remotes.some(row=>row.instanceId===record.instanceId&&row.url===address)){
      // An archived installation can already be an ordinary paired connection.
      // Reuse it; seeking a fresh SSH invite would replace its device identity.
      const result=await selectRemote(record.instanceId);
      if(result.status==="done"){
        record.state="connected";
        delete record.error;
        if(record.sshId)hostStore.bind(record.instanceId,record.sshId,configuration.target);
        persistDeployment(record);
      }
      return;
    }
    const owner = lifecycle;
    pairingDeployment = (async () => {
      try {
        if (pending) {
          const raw=await rpcRequest(pending.url,"/status",pending.credential,undefined,pending.certificate);
          if(owner!==lifecycle)throw new Error("MiBo 连接目标已变化，请重新核对后继续。");
          attachClient(pending,checkedHostStatus(pending,raw),"remote",true);
        }
        else {
          sshSettings.enabled();
          const invite = await inviteMiBoBySsh(record.server, record.version);
          if (owner !== lifecycle) throw new Error("MiBo 连接目标已变化，请重新核对后继续。");
          // The SSH target has confirmed the installed service, even if client pairing fails.
          record.state = "installed";
          record.address = address;
          record.certificate = certificate;
          await pair(address, invite, certificate, requested.fingerprint, next => {
            if (record.instanceId && record.instanceId !== next.instanceId) {
              throw new Error("服务地址上的实例与该次 MiBo 部署不符。");
            }
            record.instanceId = next.instanceId;
            record.certificate = next.certificate;
            pendingDeployments.set(record.id,next);
            persistDeployment(record);
          },requested.instanceId??record.instanceId);
        }
        if (!connection || connection !== pendingDeployments.get(record.id)) {
          throw new Error("MiBo 连接目标已变化，请重新核对后继续。");
        }
        record.state = "connected";
        pendingDeployments.delete(record.id);
        if(record.sshId&&record.instanceId)hostStore.bind(record.instanceId,record.sshId,configuration.target);
        delete record.error;
      } catch (error) { record.error = miboError(error); }
      finally {
        persistDeployment(record);
        announce();
      }
    })();
    try { await pairingDeployment; }
    finally { pairingDeployment = undefined; }
  }

  async function install(target: z.infer<typeof sshTargetSchema>, signal?: AbortSignal, requester?: () => BrowserWindow | undefined,sshId?:string): Promise<SetupReceipt | { cancelled: true }> {
    requireEnabled();
    const checkSsh=()=>{
      sshSettings.enabled();
      if(sshId){
        const selected=sshSettings.profile(sshId);
        if(selected.host!==target.host||selected.user!==target.user||selected.port!==target.port)
          throw new Error("SSH 连接已变化，请重新选择。");
      }
    };
    checkSsh();
    if (installation || pairingDeployment) throw new Error("已有 MiBo 部署在处理，请先查看当前状态。");
    const connectAfterInstall = target.connectAfterInstall ?? Boolean(target.url);
    const address = target.url ? parseMiBoAddress(target.url).origin : undefined;
    const previous = connection;
    const promptWindow = requester ? requester() : confirmationWindow();
    if (!trustedWorkspace(promptWindow)) return { cancelled: true };
    const approval = await confirmInWorkspace(promptWindow, {
      confirmText: "安装 MiBo", cancelText: "取消",
      title: "在 " + (target.user ? target.user + "@" : "") + target.host + " 安装 MiBo",
      message: connectAfterInstall ? "使用本机 SSH 身份安装 MiBo，服务地址就绪后将此 EM 配对到该主机。"
        : "使用本机 SSH 身份安装 MiBo 服务。配对可在安装后单独进行。",
    }, signal);
    if (!approval || signal?.aborted || (requester && requester() !== promptWindow)) return { cancelled: true };
    if (connection !== previous) throw new Error("当前主机已切换，请刷新后再试。");
    requireEnabled();
    checkSsh();
    if (installation || pairingDeployment) throw new Error("已有 MiBo 部署在处理，请先查看当前状态。");
    const owner = lifecycle;
    if(sshId){
      const detected=await testMiBoSsh(target);
      requireEnabled();
      checkSsh();
      if(owner!==lifecycle||installation||pairingDeployment||signal?.aborted||requester&&requester()!==promptWindow)
        throw new Error("当前安装请求已变化，请重新选择。");
      target={...target,platform:detected.platform};
    }
    const { host, user, port, platform } = target;
    const record: MiBoDeployment = {
      id: randomUUID(), state: "running", server: { host, user, port, platform }, version: miBoBuildVersion,
      address, certificate: target.certificate,sshId,
    };
    saveMiBoDeployment(home, record);
    deployment = record;
    deployments.set(record.id,record);
    saveMiBoDeployments(home,deployments.values());
    installation = (async () => {
      try {
        const deploymentDirectory = app.isPackaged ? path.join(getResourcesDir(), "mibo-deploy") : __dirname;
        const deployed = await deployMiBoBySsh(target, record.version, path.join(deploymentDirectory, "mibo-deploy.tar.gz"));
        record.state = "installed";
        if (deployed.platform === "windows") {
          record.address = parseMiBoAddress(deployed.url).origin;
          record.certificate = deployed.certificate;
          record.cleanup = deployed.cleanup;
        } else record.lingering = deployed.lingering;
        persistDeployment(record);
        if (connectAfterInstall && record.address && configuration.enabled && owner === lifecycle) await connectDeployment(record);
      } catch (error) {
        if (record.state === "running") record.state = "failed";
        record.error = miboError(error);
      } finally { persistDeployment(record); installation = undefined; announce(); }
    })();
    return reportDeployment(record);
  }

  function startConfigured() {
    const target = configuration.target, owner = lifecycle;
    const stillRequested = () => configuration.enabled && configuration.target === target && owner === lifecycle && !connection && !quitting &&
      (target?.mode === "local" || !configuration.paused);
    if (!target || !stillRequested()) return;
    if (target.mode === "local") {
      void (launching?.catch(() => {}) ?? Promise.resolve()).then(() => {
        if (stillRequested()) return launchLocal(false,target.lan);
      }).catch(error => console.warn("[mibo]",miboError(error)));
    } else {
      let retrying:Promise<void>|undefined;
      const retry = () => {
        if(stillRequested()&&!retrying)retrying=connect(target,"remote",false).catch(()=>{
          if(stillRequested()){syncRecovery(target,retry);void refreshServiceRecovery(target);if(lastRecovery!==currentRecovery())announce();}
        }).finally(()=>{retrying=undefined;});
      };
      void connect(target,"remote",false).catch(() => {
        if (stillRequested()){socket = watchMiBoEvents(target,retry,retry);syncRecovery(target,retry);void refreshServiceRecovery(target);if(lastRecovery!==currentRecovery())announce();}
      });
    }
  }
  startConfigured();
  app.once("before-quit", () => { quitting = true; disconnect(); stopLocal(); history.close(); });

  async function setConnectionPaused(paused: boolean) {
    const target = configuration.target;
    if (!target) throw new Error("请先连接 Bot 主机。");
    if (paused ? configuration.paused : !configuration.paused && connection && state.state !== "offline") return;
    save({ ...configuration, paused: paused || undefined });
    disconnect();
    announce();
    if (paused) return;
    try {
      if (target.mode === "remote") await connect(target, "remote", false);
      else {
        await launching?.catch(() => {});
        if (configuration.target !== target || configuration.paused || connection) return;
        await launchLocal(false, target.lan);
      }
    } catch (error) {
      if (configuration.target === target) startConfigured();
      throw error;
    }
  }

  async function disconnectCurrentDevice(target: Extract<MiBoDesktopSettings["target"], { mode: "remote" }>) {
    if (configuration.target !== target) throw new Error("当前主机已切换，请刷新后再试。");
    await unlinkMiBoConnection(target);
    if (configuration.target === target) {
      save({ enabled: configuration.enabled },target.instanceId);
      disconnect();
      announce();
    }
  }

  async function revokeDevice(instanceId?: string) {
    setupConnection(instanceId);
    const saved = configuration.target;
    if (saved?.mode === "remote") await disconnectCurrentDevice(saved);
    else await setConnectionPaused(true);
    return { status: "done" };
  }

  const controller: SetupController = {
    appearanceStyle:()=>service?.appearanceStyle??legacyAppearance,
    actorSnapshot:()=>actorFeed.snapshot(),
    async throwCard(signal){
      if(connection?.instanceId!==signal.instanceId||!state.access?.manage||!device?.online())return "unavailable";
      return z.enum(["queued","none","multiple","busy","unavailable","duplicate"]).parse(await rpc("pet-throw",[signal],4_000));
    },
    directPet:touch=>{
      if(!state.access?.manage||!device?.online())return Promise.resolve(null);
      const next={...touch};
      if(!service?.petEmotions&&next.previous&&isPetEmotion(next.previous))delete next.previous;
      return rpc("pet-direct",[service?.petProtocol===2?{...next,protocol:2,...(service.petEmotions?{emotions:true}:{})}:next],8_000);
    },
    refreshCompanion(){clearCompanion();if(companion?.enabled())refreshBackgroundHistory(true);},
    status, connectionEpoch:()=>lifecycle, savedHosts, selectRemote, sshConfig:sshSettings.execute,
    launchLocal: configureLocal, pair:(url,invite,cert,fingerprint,id)=>pair(url,invite,cert,fingerprint,undefined,id), install, providerOptions, providerFiles, setupInstance, invite: inviteDevice,
    requestMobilePairing, acceptMobilePairing, rejectMobilePairing, listPendingMobilePairs,
    async copyProvider(provider, instanceId) {
      const target = setupConnection(instanceId);
      if (!canCopyProvider(target)) throw new Error("请先连接本机 MiBo 或通过 HTTPS 连接远端主机。");
      const source = await getNativeConfig(store);
      if (connection !== target) throw new Error("MiBo 实例已经切换，请刷新后再试。");
      const copied = z.object({ provider: z.string(), copiedApiKey: z.boolean() })
        .parse(await rpc("copy-provider", [{...source.providerCopy(provider),addOnly:true}]));
      await statusRead?.promise;
      await updateStatus();
      if(connection!==target)throw new Error("MiBo 实例已经切换，请刷新后再试。");
      return { ...copied, setup: status() };
    },
    async verify(id) {
      if (id) {
        const record = deploymentFor(id);
        const pending = installation ?? pairingDeployment;
        if (pending) await Promise.race([pending, delay(2500, undefined, { ref: false })]);
        deploymentFor(id);
        if (record.state === "connected" && connection?.instanceId === record.instanceId) await updateStatus();
        return reportDeployment(record);
      }
      if (configuration.paused) return status();
      if (configuration.target?.mode === "local" && !connection) await launchLocal(false,configuration.target.lan);
      else if (configuration.target?.mode === "remote" && !connection) await connect(configuration.target, "remote", false);
      await updateStatus();
      return status();
    },
    async pairDeployment(id, address) {
      const record=deploymentFor(id);
      await connectDeployment(record, address);
      return reportDeployment(record);
    },
    async config(patch, instanceId) {
      const target = setupConnection(instanceId);
      const result = await rpcRequest(target.url, "/config", target.credential, patch, target.certificate);
      await statusRead?.promise;
      if (connection === target) await updateStatus();
      return result;
    },
    async grant(enabled, instanceId, signal, requester) {
      const target = setupConnection(instanceId);
      const selected = device;
      if (!selected) throw new Error("请先连接 MiBo。");
      if (enabled && !await confirmProjectAccess(target.url, signal, requester)) return { cancelled: true };
      if (device !== selected) throw new Error("当前 MiBo 实例已切换，请重新核对授权。");
      setProjectManagement(target, enabled);
      return { enabled };
    },
    devices: listDevices,
    async models(query, instanceId) {
      setupConnection(instanceId);
      const rows = z.array(z.object({provider:z.string(),id:z.string(),providerLabel:z.string(),label:z.string()}).passthrough())
        .parse(await rpc("models",[]));
      const filter = query?.trim().toLowerCase() ?? "";
      return rows.filter(model=>[model.provider,model.id,model.providerLabel,model.label].some(value=>value.toLowerCase().includes(filter))).slice(0,80);
    },
    revokeDevice,
    localProjects: () => projects.list().filter(p => p.exists).map(({ id, name, path }) => ({ id, name, path })),
  };
  current = controller;
  return controller;
}

const setupActions = ["status", "local", "invite", "connect", "ssh", "ssh_config", "select_host", "verify", "capabilities", "model", "models",
  "copy_provider", "new_provider", "grant", "usage", "devices", "revoke_device"] as const;
const deployOptions=sshTargetSchema.pick({url:true,certificate:true,deploymentMode:true,connectAfterInstall:true});
const action = z.object({ action: z.enum(setupActions),
  url: z.string().optional(), invite: z.string().optional(), certificate: z.string().optional(), fingerprint: z.string().optional(), setupId: z.uuid().optional(),
  instanceId: z.uuid().optional(),sshId:z.uuid().optional(),sshOptions:deployOptions.optional(),sshRequest:easyMintSshAction.optional(),
  lan: miboLanTarget.nullable().optional(), provider: z.string().min(1).max(128).optional(), reuseProvider: z.boolean().optional(),
  server: sshTargetSchema.optional(), model: z.object({ provider: z.string(), id: z.string() }).strict().optional(),
  capabilities: z.partialRecord(capabilityId, z.boolean()).optional(), manageProjects: z.boolean().optional(),
  query: z.string().max(200).optional() }).strict();

export async function createMiBoSetupTool(chooseProvider?: (providerName: string, destination?: string, signal?: AbortSignal) => Promise<ProviderChoice | undefined>, requester?: () => BrowserWindow | undefined) {
  if (!current) return;
  const defineTool = await getDefineToolFn();
  let startNewFor: string | undefined;
  let pendingSetup:{ id:string; epoch:number; controller:SetupController }|undefined;
  function followSetup(controller:SetupController,record:DeploymentReceipt){
    pendingSetup=record.state==="running" || record.state==="installed"
      ? {id:record.id,epoch:controller.connectionEpoch(),controller}:undefined;
  }
  async function firstProviderChoice(controller: SetupController, options: ProviderSetup, provider?: string, signal?: AbortSignal,
    reconsider = false) {
    const instanceId = options.firstChoiceFor ?? (reconsider && options.destination && options.providers.length ? options.instanceId : undefined);
    if (!instanceId) return;
    const candidate = options.providers.find(row => row.id === (provider ?? options.defaultProvider)) ?? (provider ? undefined : options.providers[0]);
    if (!candidate) return;
    const choice = startNewFor === instanceId && !reconsider ? "new_provider" : await chooseProvider?.(candidate.name, options.destination, signal);
    signal?.throwIfAborted();
    if (!choice) return { setup: controller.status(), providerSetup: options, choiceRequired: true };
    const latest = await controller.providerOptions(instanceId);
    if (latest.instanceId !== instanceId || (options.firstChoiceFor && latest.firstChoiceFor !== instanceId)) {
      throw new Error("MiBo 的配置状态已变化，请重新核对。");
    }
    if (choice === "copy_provider") return { choice, ...await controller.copyProvider(candidate.id, instanceId) };
    startNewFor = instanceId;
    return { choice, setup: controller.status(), ...controller.providerFiles() };
  }
  return defineTool({
    name: "mibo_setup", label: "配置 MiBo",
    executionMode: "sequential",
    description: "配置 MiBo 主机、模型、能力和项目授权。status 查看活动主机、已配对主机和部署回执；local 启动本机已有运行件，select_host 按实例 ID 切换已配对远程。connect 用邀请直连已有主机，或指定 setupId 续配历史部署。ssh_config 管理 EasyMint 的 SSH 连接；ssh 按 sshId 安装独立 MiBo，sshOptions.connectAfterInstall 决定安装后是否配对。日常设置默认只作用于活动实例。verify 核对主机或明确的部署，不据回执猜测连接。",
    parameters: { type: "object", required: ["action"], additionalProperties: false, properties: {
      action: { type: "string", enum: [...setupActions] },
      url: { type: "string" }, invite: { type: "string" }, certificate: { type: "string" }, fingerprint: { type: "string" },
      setupId: { type: "string", description: "SSH 部署回执的 deployment.id。用于查询、继续配对或配置该部署对应的已连接实例。" },
      instanceId: { type: "string", description: "status 中当前连接的实例 ID。可明确把配置动作指向该实例。" },
      sshId:{type:"string",description:"已启用的 EasyMint SSH 连接 ID，由 ssh_config/list 或界面选择提供。"},
      sshOptions:{type:"object",additionalProperties:false,properties:{url:{type:"string"},certificate:{type:"string"},
        deploymentMode:{type:"string",enum:["cloud","lan","local"]},connectAfterInstall:{type:"boolean"}}},
      sshRequest:{type:"object",additionalProperties:false,required:["action"],properties:{
        action:{type:"string",enum:["list","read","save","remove","test"]},id:{type:"string"},
        server:{type:"object",additionalProperties:false,required:["label","host"],properties:{
          label:{type:"string"},host:{type:"string"},user:{type:"string"},port:{type:"integer"},
        }},
      }},
      lan: { anyOf: [
        { type: "object", properties: { host: { type: "string" }, port: { type: "integer" } }, required: ["host"], additionalProperties: false },
        { type: "null" },
      ], description: "开启局域网时从 status 的 lanAddresses 选择 host，端口默认 " + defaultMiBoLanPort + "。省略时沿用本机已保存的接入设置，null 关闭局域网接入。" },
      provider: { type: "string", description: "local 首次初始化或 copy_provider 要复制的本机供应商 ID。省略时使用本机默认供应商。" },
      reuseProvider: { type: "boolean", description: "仅用户明确要求导入时填 true。只添加供应商，不切换默认模型。" },
      server: { type: "object", properties: {
        host: { type: "string", description: "SSH 地址或本机 OpenSSH 已配置的别名。" },
        user: { type: "string", description: "SSH 登录账号。已在别名中设置时可省略。" },
        port: { type: "integer", description: "SSH 端口。省略时沿用本机 SSH 设置。" },
        platform: { type: "string", enum: ["windows", "linux"] },
        deploymentMode: { type: "string", enum: ["cloud", "lan", "local"], description: "仅在用户明确选定时传入。省略保留已有设置，不按地址推断。" },
        url: { type: "string", description: "安装成功后可用于配对的 MiBo 服务地址。" },
        certificate: { type: "string", description: "MiBo HTTPS 使用自签证书时提供可信的 PEM 证书。" },
        connectAfterInstall: { type: "boolean", description: "用户选择安装后立即连接时填 true，只安装时填 false。省略时仅在明确给出服务地址时尝试配对。" },
      }, required:["host"], additionalProperties:false },
      model: { type: "object", properties:{provider:{type:"string"},id:{type:"string"}},required:["provider","id"],additionalProperties:false },
      capabilities: { type: "object", additionalProperties: { type: "boolean" } },
      query: { type: "string", description: "按供应商或模型名称查询当前可用模型。" },
      manageProjects: { type: "boolean", description: "grant 开启或关闭管理本机项目。" },
    }},
    async execute(_id, raw, signal) {
      const args = action.parse(raw);
      const controller = current;
      if (!controller) throw new Error("当前没有 EasyMint 桌面配置入口。");
      if(pendingSetup && (pendingSetup.controller!==controller || pendingSetup.epoch!==controller.connectionEpoch()))pendingSetup=undefined;
      const instance = () => controller.setupInstance(args.setupId,args.instanceId);
      let result: unknown;
      switch (args.action) {
        case "status": {
          const epoch=controller.connectionEpoch();
          const providerSetup=await controller.providerOptions(args.instanceId);
          if(epoch!==controller.connectionEpoch())throw new Error("MiBo 实例已经切换，请刷新后再试。");
          result={setup:controller.status(),savedHosts:controller.savedHosts(),providerSetup,localProjects:controller.localProjects()};break;
        }
        case "select_host": {
          if(!args.instanceId)throw new Error("请选择已配对主机的实例 ID。");
          result=await controller.selectRemote(args.instanceId,requester?.());
          pendingSetup=undefined;
          break;
        }
        case "ssh_config": {
          if(!args.sshRequest)throw new Error("请选择 SSH 配置操作。");
          if(args.sshRequest.action==="enable")throw new Error("请在 EasyMint 设置中更改 SSH 开关。");
          result=await controller.sshConfig(args.sshRequest);break;
        }
        case "local": {
          const id = await controller.launchLocal(args.lan);
          pendingSetup = undefined;
          const setup = controller.status();
          if (setup.connection.paused) { result = { setup }; break; }
          if (args.reuseProvider === false) startNewFor = id;
          const options = await controller.providerOptions(id);
          const provider = args.provider ?? options.defaultProvider;
          const reuse = args.reuseProvider === true;
          if (reuse && options.firstChoiceFor === id && provider && options.providers.some(row => row.id === provider)) {
            signal?.throwIfAborted();
            result = { choice: "copy_provider", ...await controller.copyProvider(provider, id) };
          } else result = { setup: controller.status(), providerSetup: options };
          break;
        }
        case "invite": result = await controller.invite(instance()); break;
        case "connect": {
          const resumeId = args.setupId ?? (args.invite || args.instanceId ? undefined : pendingSetup?.id);
          if (resumeId) {
            if (args.invite) throw new Error("续接 SSH 部署时只需 setupId，配对邀请由原服务器生成。");
            const resumed = await controller.pairDeployment(resumeId, args);
            followSetup(controller,resumed.deployment);
            result = resumed;
            if (resumed.deployment?.state === "connected" && resumed.connection?.instanceId && resumed.connection.instanceId === resumed.deployment.instanceId) {
              result = await firstProviderChoice(controller, await controller.providerOptions(resumed.connection.instanceId), args.provider, signal) ?? resumed;
            }
            break;
          }
          if (!args.url || !args.invite) throw new Error("连接已有服务需要地址和配对邀请。");
          await controller.pair(args.url, args.invite, args.certificate, args.fingerprint,args.instanceId);
          pendingSetup = undefined;
          result = await firstProviderChoice(controller, await controller.providerOptions(), args.provider, signal) ?? controller.status();
          break;
        }
        case "ssh": {
          if(args.sshId&&args.server)throw new Error("请使用已选 SSH 连接或直接地址之一。");
          let target=args.server;
          if(args.sshId){
            const profile=await controller.sshConfig({action:"read",id:args.sshId});
            if(!("server" in profile))throw new Error("找不到这个 SSH 连接。");
            const {id:_id,label:_label,...endpoint}=profile.server;
            target=sshTargetSchema.parse({...endpoint,...args.sshOptions});
          }
          if (!target) throw new Error("请从 SSH 连接中选择服务器。");
          const installed = await controller.install(target, signal, requester,args.sshId);
          if ("deployment" in installed) followSetup(controller,installed.deployment);
          result = installed;
          break;
        }
        case "verify": {
          if (args.url) throw new Error("若要使用该地址继续配对，请调用 connect。verify 用于核对状态。");
          const setupId=args.setupId ?? (args.instanceId?undefined:pendingSetup?.id);
          if(args.instanceId)controller.setupInstance(args.setupId,args.instanceId);
          const checked=await controller.verify(setupId);
          if(setupId && pendingSetup?.id===setupId && checked.deployment)followSetup(controller,checked.deployment);
          result=checked;
          break;
        }
        case "capabilities":
          if (!args.capabilities) throw new Error("请提交要修改的能力。");
          result = await controller.config({ capabilities: args.capabilities }, instance()); break;
        case "model": {
          if (!args.model) throw new Error("请选择模型和供应商。");
          const id = instance();
          const selection = await firstProviderChoice(controller, await controller.providerOptions(id), args.model.provider, signal);
          if (selection) { result = selection; break; }
          result = await controller.config({ model: args.model }, id);
          break;
        }
        case "usage": result = await controller.config({ usage: true }, instance()); break;
        case "models": result = await controller.models(args.query, instance()); break;
        case "copy_provider": {
          const id = instance();
          result = await firstProviderChoice(controller, await controller.providerOptions(id), args.provider, signal, true) ??
            await controller.copyProvider(args.provider, id);
          break;
        }
        case "new_provider": result = await firstProviderChoice(controller, await controller.providerOptions(instance()), args.provider, signal) ??
          { provider: args.provider, ...controller.providerFiles() }; break;
        case "devices": result = await controller.devices(instance()); break;
        case "revoke_device": result = await controller.revokeDevice(instance()); break;
        case "grant":
          if (args.manageProjects === undefined) throw new Error("请选择是否允许管理本机项目。");
          result = await controller.grant(args.manageProjects, instance(), signal, requester); break;
      }
      return { content: [{ type: "text" as const, text: JSON.stringify(result) }], details: {} };
    },
  });
}
