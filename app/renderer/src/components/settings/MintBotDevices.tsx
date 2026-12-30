
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { CircleQuestionMark, Monitor, ScanLine, MonitorSmartphone } from "lucide-react";
import { ComposerPopover } from "../ui/ComposerPopover";
import QRCode from "qrcode";
import type { MiBoDeviceInfo, MiBoDeviceSettingsAction, MiBoDeviceSettingsResult } from "@shared/mibo-runtime";
import { appText, uiText } from "../../lib/i18n";
import { toast } from "../ui/Toast";
import { Modal } from "../ui/Modal";
import { Select } from "../Select";
import { Toggle } from "../ui/Toggle";
import { SettingsHelp } from "./SettingsHelp";
import "./mibo-host-settings.css";
import {MiBoHostPicker} from "./MiBoHostPicker";

const platformNames = { darwin: "macOS", win32: "Windows", linux: "Linux" };
type DeviceConnection = Extract<MiBoDeviceSettingsResult, { connection: unknown }>;

export function MiBoPairingForm({ onDone }: { onDone(): void }) {
  const field = useId();
  const [information, setInformation] = useState("");
  const [manual, setManual] = useState(false);
  const [address, setAddress] = useState("");
  const [invite, setInvite] = useState("");
  const [fingerprint, setFingerprint] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const ready = manual ? !!(address.trim() && invite.trim()) : !!information.trim();
  async function connect() {
    if (!ready || busy) return;
    setBusy(true);
    setError("");
    try {
      const host = address.trim();
      const pairing = manual ? JSON.stringify({ url: host.includes("://") ? host : "https://" + host,
        invite: invite.trim(), fingerprint: fingerprint.trim() || undefined }) : information;
      const result = await window.electronAPI.mintBot.deviceSettings({ action: "pair", information: pairing });
      if ("status" in result && result.status === "done") onDone();
    } catch (reason) { setError(appText(String(reason))); }
    finally { setBusy(false); }
  }
  return <form className="mintbot-device-editor mintbot-pairing-form em-flat-fields" onSubmit={event => { event.preventDefault(); void connect(); }}>
    {manual ? <>
      <label htmlFor={field + "-address"}>{uiText("mintbot.pairingAddress")}</label>
      <input className="em-input" id={field + "-address"} value={address} disabled={busy} spellCheck={false} onChange={event => setAddress(event.target.value)} />
      <label htmlFor={field + "-invite"}>{uiText("mintbot.pairingInvite")}</label>
      <input className="em-input" id={field + "-invite"} value={invite} disabled={busy} autoComplete="off" onChange={event => setInvite(event.target.value)} />
      <label htmlFor={field + "-fingerprint"}>{uiText("mintbot.pairingFingerprint")}</label>
      <input className="em-input" id={field + "-fingerprint"} value={fingerprint} disabled={busy} onChange={event => setFingerprint(event.target.value)} />
    </> : <>
      <label htmlFor={field}>{uiText("mintbot.pairingInformation")}</label>
      <textarea className="em-input" id={field} rows={3} spellCheck={false} value={information} disabled={busy} onChange={event => setInformation(event.target.value)} />
    </>}
    {error && <p role="alert">{error}</p>}
    <div className="mintbot-device-actions">
      <button type="submit" className="settings-action btn-accent" disabled={busy || !ready}>
        {uiText(busy ? "mintbot.pairingInProgress" : "mintbot.connectExisting")}
      </button>
      <button type="button" className="settings-action" disabled={busy} onClick={() => { setManual(value => !value); setError(""); }}>
        {uiText(manual ? "mintbot.pastePairing" : "mintbot.manualPairing")}
      </button>
    </div>
  </form>;
}

export function NetworkHelp() {
  const [open,setOpen]=useState(false);
  const anchor=useRef<HTMLButtonElement>(null),panel=useRef<HTMLDivElement>(null);
  const id=useId(), title=uiText("mintbot.network.title");
  return <>
    <button type="button" ref={anchor} className="mibo-network-help" aria-expanded={open}
      aria-controls={open?id:undefined} aria-haspopup="dialog" onClick={()=>setOpen(!open)}>
      <span>{title}</span><CircleQuestionMark size={16} strokeWidth={1.8} aria-hidden="true"/>
    </button>
    {open&&<ComposerPopover anchor={anchor} panel={panel} id={id} aria-label={title} className="mibo-network-popover"
      onDismiss={reason=>{setOpen(false);if(reason==="escape")anchor.current?.focus();}}>
      <p>{uiText("mintbot.network.setup")}</p>
      <p>{uiText("mintbot.network.conditions")}</p>
      <p>{uiText("mintbot.network.tech")}</p>
    </ComposerPopover>}
  </>;
}
function LocalNetworkAccess({ lan, busy, update,remote,instanceId }: {
  remote?:DeviceConnection["remoteAccess"];instanceId?:string;
  lan: NonNullable<DeviceConnection["lan"]>; busy: boolean; update(action: MiBoDeviceSettingsAction): Promise<void>;
}) {
  const [address, setAddress] = useState("");
  const addressId=useId();
  const choosingRemote=useRef(false);
  const resetChoice=useCallback(()=>()=>{choosingRemote.current=false;},[]);
  const pending=remote?.pendingDevices?.length;
  function changeRemote(value:boolean){
    if(!instanceId)return;
    if(value && !remote?.enabled && !enabled && !chosen && lan.addresses.length>1){
      choosingRemote.current=true;
      document.getElementById(addressId)?.click();
      return;
    }
    void update({action:"set-remote-access",instanceId,enabled:value,...(value && !enabled && chosen?{host:chosen}:{})});
  }
  const enabled = !!lan.host && lan.addresses.includes(lan.host);
  const chosen = lan.addresses.includes(address) ? address : lan.addresses.length === 1 ? lan.addresses[0]! : "";
  return <section className="mh-group">
    <div className="mh-heading">{remote ? <NetworkHelp/> : uiText("mintbot.network.title")}</div>
    <div className="mh-card">
      <div className="mh-row">
        <div className="mh-label">
          <h3>{uiText("mintbot.lanAccess")}</h3>
          {!enabled && (!remote || lan.host) && <p>{uiText(lan.host ? "mintbot.lanAddressChanged" : "mintbot.lanExplanation")}</p>}
        </div>
        <div className="mintbot-device-actions mh-lan">
          {!enabled && lan.addresses.length > 0 && <>
            <Select id={addressId} borderless value={chosen} options={lan.addresses.map(value => ({ value, label: value }))} disabled={busy}
              aria-label={uiText("mintbot.lanAddress")} placeholder={uiText("mintbot.lanAddress")} registerDismiss={resetChoice}
              onChange={host=>{
                setAddress(host);
                if(choosingRemote.current && instanceId)void update({action:"set-remote-access",instanceId,enabled:true,host});
              }} />
            {lan.host && <button type="button" className="settings-action" disabled={busy || !chosen}
              onClick={() => void update({action:"set-lan",host:chosen})}>{uiText("mintbot.startLan")}</button>}
          </>}
          {!enabled && !lan.addresses.length && <small>{uiText("mintbot.lanUnavailable")}</small>}
          <Toggle ariaLabel={uiText("mintbot.lanAccess")} checked={!!lan.host}
            disabled={busy || (!lan.host && !chosen)}
            onChange={on => void update({action:"set-lan",host:on ? chosen : null})} />
        </div>
      </div>
      {remote && instanceId && <div className="mh-row">
        <div className="mh-inline"><h3>{uiText("mintbot.network.remote")}</h3>
        {remote.state!=="off" && <span role="status">{pending && ["ready","active","waiting"].includes(remote.state)
          ? uiText("mintbot.network.pending",{count:pending}) : uiText("mintbot.network."+remote.state)}</span>}
        {remote.state==="unavailable" && <button className="settings-action" type="button" disabled={busy}
          onClick={()=>changeRemote(true)}>{uiText("mintbot.network.retry")}</button>}
        </div>
        <Toggle ariaLabel={uiText("mintbot.network.remote")} checked={remote.enabled} disabled={busy}
          onChange={changeRemote}/>
      </div>}
    </div>
  </section>;
}

/**
 * 手机端接入 MiBo 的入口：二维码只带**这台电脑**的地址与端口，连接信息不走二维码。
 *
 * 手机扫完连上来发 `mibo.pairing`，主进程挂起这条命令等用户在**窗口级确认框**里点「允许」
 * （`MiBoMobilePairRequestModal`，挂在 App 根——面板被关掉时请求也照样能确认），
 * 之后才向主机要一次性邀请、并把邀请与证书指纹经已加密的通道回给手机。
 * 二维码因此保持在 29×29（与 App 配对短码同级），扫起来不费劲；授权点也明确落在人手上。
 */
function MiBoMobilePairing({disabled=false}:{disabled?:boolean}) {
  const [link, setLink] = useState<{ qr: string; host: string; hosts: string[]; port: number }>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  /** 按选中的地址出码：多网卡（虚拟网卡 / VPN）机器上，第一个地址未必是手机能连到的那个。 */
  async function show(host: string, hosts: string[], port: number) {
    const uri = `easymint://mibo?h=${encodeURIComponent(host)}&p=${port}`;
    setLink({ qr: await QRCode.toDataURL(uri, { width: 240, margin: 1, errorCorrectionLevel: "L" }), host, hosts, port });
  }

  async function open() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const target = await window.electronAPI.mintBot.mobilePairingTarget();
      if (!target.hosts.length) throw new Error(uiText("mintbot.mobilePairingNoLan"));
      if (!target.enabled) throw new Error(uiText("mintbot.mobilePairingNoChannel"));
      await show(target.hosts[0]!, target.hosts, target.port);
    } catch (reason) { setError(appText(String(reason))); }
    finally { setBusy(false); }
  }

  return <>
    <button type="button" className="settings-action inline-flex items-center gap-2" disabled={busy || disabled} onClick={() => void open()}>
      <ScanLine size={16} aria-hidden="true" />
      {uiText("mintbot.connectMobile")}
    </button>
    {error && <p role="alert">{error}</p>}
    {link && <Modal onClose={() => setLink(undefined)} overlayClassName="bg-black/40">
      <div className="mintbot-panel mintbot-settings-dialog p-5 gap-3">
        <h3>{uiText("mintbot.connectMobile")}</h3>
        <img src={link.qr} alt={uiText("mintbot.connectMobile")} className="w-[240px] h-[240px] rounded-md self-center" />
        <small className="text-text-muted text-center">{uiText("mintbot.mobilePairingHint")}</small>
        <div className="text-center">
          <small className="text-text-muted">{uiText("mintbot.mobilePairingHost")}</small>
          <div className="font-mono text-text-primary select-text break-all">{link.host}:{link.port}</div>
        </div>
        {link.hosts.length > 1 && (
          <div className="flex flex-wrap justify-center gap-1.5">
            {link.hosts.map((host) => (
              <button key={host} type="button" onClick={() => void show(host, link.hosts, link.port)}
                className="settings-action font-mono text-xs" aria-pressed={host === link.host}>{host}</button>
            ))}
          </div>
        )}
      </div>
    </Modal>}
  </>;
}

export function MiBoDeviceSettings({ controls, reachable, section = "all",onGuidedChat,initialHostAdd,onHostAddOpened,onConfigureSsh }: {
  controls?: ReactNode; reachable: boolean; section?: "all" | "host" | "devices"; onGuidedChat?:()=>void;
  initialHostAdd?:"ssh";onHostAddOpened?():void;onConfigureSsh?():void;
}) {
  const api = window.electronAPI.mintBot;
  const [host, setHost] = useState<DeviceConnection>();
  const [roster, setRoster] = useState<{ instanceId: string; deviceId: string; devices: MiBoDeviceInfo[] }>();
  const [revision, setRevision] = useState(0);
  const [pending, setPending] = useState<MiBoDeviceSettingsAction["action"]>();
  const [error, setError] = useState("");
  const busy = !!pending;
  const connection = host?.connection;
  const connected = connection ? connection.state === "connected" || connection.state === "needs-model" : reachable;
  const local = host?.localProjects;
  const devices = roster && roster.instanceId === local?.instanceId && roster.deviceId === local.deviceId ? roster.devices : [];
  const manage = reachable && devices.some(row => row.currentClient && row.access?.manage);
  const unclaimed = reachable && devices.some(row => row.currentClient && row.access) && !devices.some(row => row.access?.manage);

  useEffect(() => api.onDevicesChanged?.(() => setRevision(value => value + 1)), [api]);
  useEffect(() => {
    let active = true;
    void api.deviceSettings({ action: "connection" }).then(async info => {
      if (!active || !("connection" in info)) return;
      setHost(info);
      const { localProjects } = info;
      if (section === "host" || !reachable || info.connection.state === "offline" || !localProjects) return;
      const { instanceId, deviceId } = localProjects;
      const rows = await api.devices();
      if (active) setRoster(rows.some(row => row.currentClient && row.id === deviceId) ? { instanceId, deviceId, devices: rows } : undefined);
    }).catch(reason => { if (active) setError(appText(String(reason))); });
    return () => { active = false; };
  }, [api, reachable, revision, section]);

  async function update(action: MiBoDeviceSettingsAction) {
    if (busy) return;
    setPending(action.action);
    setError("");
    try {
      const result = await api.deviceSettings(action);
      if ("status" in result && result.status === "done" && action.action === "invite") toast(uiText("mintbot.inviteCopied"));
    } catch (reason) { setError(appText(String(reason))); }
    finally { setPending(undefined); setRevision(value => value + 1); }
  }

  async function copyClaim() {
    if (!local) return;
    await navigator.clipboard.writeText(JSON.stringify({ instanceId: local.instanceId, deviceId: local.deviceId }));
    toast(uiText("mintbot.deviceClaimCopied"));
  }

  return <div className="mintbot-device-settings mh-settings">
    {!connection && controls && <div className="mh-card">{controls}</div>}
    {section !== "devices" && connection && (
      <MiBoHostPicker controls={controls} connectionActions={connection.mode&&<div className="mintbot-device-actions mh-actions">
        <button type="button" className="settings-action" disabled={busy}
          onClick={()=>void update({action:"set-paused",paused:connected&&!connection.paused})}>
          {uiText(connected&&!connection.paused?"mintbot.pauseConnection":"mintbot.startConnection")}
        </button>
        {connection.canRestartService && connection.instanceId && <button type="button" className="settings-action"
          disabled={busy} onClick={()=>void update({action:"restart-service",instanceId:connection.instanceId!})}>
          {uiText(pending==="restart-service"?"mintbot.linkRecovery.starting":"mibo.service.restart")}
        </button>}
        {host?.canRestartGuard && connection.state==="connected" && !connection.paused && connection.access?.manage===true && connection.instanceId &&
          <button type="button" className="settings-action" disabled={busy}
            onClick={()=>void update({action:"restart-guard",instanceId:connection.instanceId!})}>
            {uiText("mibo.guard.restart")}
          </button>}
      </div>}
        connection={connection} hosts={host?.savedHosts??[]} busy={busy} selecting={pending==="select-host"} onGuidedChat={onGuidedChat}
        initialHostAdd={initialHostAdd} onHostAddOpened={onHostAddOpened} onConfigureSsh={onConfigureSsh}
        onSelect={instanceId=>void update({action:"select-host",instanceId})}
        renderPairing={finish=><MiBoPairingForm onDone={()=>{finish();setRevision(value=>value+1);}}/>}
        localOptions={<>
          {host?.lan && !connection.paused && connection.access?.manage !== false &&
            <LocalNetworkAccess lan={host.lan} busy={busy} update={update} remote={host.remoteAccess} instanceId={connection.instanceId} />}
          {pending === "set-lan" && <p role="status">{uiText("mintbot.updatingLan")}</p>}
        </>}/>
    )}
    {error&&<p role="alert">{error}</p>}
    {section !== "host" && <>
      <section className="mh-group mh-devices">
        <div className="mh-heading">{uiText("mintbot.deviceList")}
          {manage && (host?.canInvite || host?.lan) &&
            <SettingsHelp label={uiText("mintbot.pairingHelpLabel")}>
              <p>{uiText(host.canInvite?"mintbot.pairingHelp":"mintbot.network.pairFirst")}</p>
            </SettingsHelp>}
        {manage && (host?.canInvite || host?.lan) && <div className="mintbot-device-actions mh-pair">
            <MiBoMobilePairing disabled={!host.canInvite} />
            {host.canInvite && <button type="button" className="settings-action" disabled={busy}
              onClick={() => void update({ action: "invite" })}>{uiText("mintbot.addDevice")}</button>}
        </div>}
        </div>
        <div className="mh-card">
          {unclaimed && <div className="mintbot-device-editor">
            <p>{uiText("mintbot.deviceOwnerMissing")}</p>
            <div className="mintbot-device-actions">
              <button type="button" className="settings-action" disabled={!local}
                onClick={() => void copyClaim().catch(reason => setError(appText(String(reason))))}>{uiText("mintbot.copyDeviceClaim")}</button>
              <button type="button" className="settings-action" onClick={() => setRevision(value => value + 1)}>{uiText("mintbot.refreshDevices")}</button>
            </div>
          </div>}
          {manage && host && !host.canInvite && !host.lan && <p role="status">{uiText("mintbot.inviteNeedsReachableHost")}</p>}
          {!reachable && <p>{uiText("mintbot.resumeToRefreshDevices")}</p>}
          {!!devices.length && <ul className="mintbot-device-list">{devices.map(device => <li key={device.id}>
            <div className="mh-device-name">
              {device.platform ? <Monitor size={17} strokeWidth={1.7} aria-hidden="true"/> : <MonitorSmartphone size={17} strokeWidth={1.7} aria-hidden="true"/>}
              <div><strong>{device.label}</strong>
                {device.platform && device.label !== platformNames[device.platform] && <small>{platformNames[device.platform]}</small>}
                {device.currentClient && <small>{uiText("mintbot.currentClient")}</small>}
                {host?.remoteAccess?.pendingDevices?.includes(device.id) && <small>{uiText("mintbot.network.unsynced")}</small>}
              </div>
            </div>
            {reachable && <small data-online={device.online}>{uiText(device.online ? "mintbot.deviceOnline" : "mintbot.deviceOffline")}</small>}
            {device.currentClient && <button type="button" className="settings-action" disabled={busy}
              onClick={() => void update({ action: "disconnect", deviceId: device.id })}>{uiText("mintbot.disconnectDevice")}</button>}
          </li>)}</ul>}
        </div>
      </section>
      <section className="mh-group">
        <div className="mh-heading">{uiText("mintbot.localPermissions")}</div>
        <div className="mh-card">
          {(["manage-projects", "manage-device"] as const).map(action => {
            const project = action === "manage-projects";
            const label = uiText(project ? "mintbot.operateProject" : "mintbot.operateDevice");
            return <div key={action} className="mh-row">
              <div className="mintbot-device-actions min-w-0 flex-1">
                <h3>{label}</h3>
                <SettingsHelp label={uiText(project ? "mintbot.operateProjectHelp" : "mintbot.operateDeviceHelp")}>
                  {uiText(project ? "mintbot.operateProjectDetail" : "mintbot.operateDeviceDetail")}
                </SettingsHelp>
              </div>
              <Toggle ariaLabel={label} checked={!!(project ? local?.enabled : local?.commandsEnabled)}
                disabled={busy || !local} onChange={enabled => {
                  if (local) void update({ action, instanceId:local.instanceId, deviceId:local.deviceId, enabled });
                }} />
            </div>;
          })}
        </div>
      </section>
    </>}
  </div>;
}
