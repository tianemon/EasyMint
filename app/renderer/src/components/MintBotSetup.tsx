import { useState } from "react";
import { appText, uiText } from "../lib/i18n";
import type { MiBoRecovery } from "@shared/mibo-runtime";
import { miBoRecoveryText } from "../lib/mibo-connection-status";
import type { MintBotStyle } from "@shared/mintbot";
import { MiBoPreview } from "./MiBoAvatar";
import { toast } from "./ui/Toast";
import { MiBoDeviceSettings, MiBoPairingForm } from "./settings/MintBotDevices";

const features = ["conversation", "tasks", "devices"] as const;

export function MintBotSetup({ offline, style, paused = false, recovery, canRestartService, onOpenConnection }: { offline: boolean; style?:MintBotStyle; paused?: boolean; recovery?: MiBoRecovery; canRestartService?: boolean; onOpenConnection?: () => void }) {
  const api = window.electronAPI.mintBot;
  const [opening, setOpening] = useState(false);
  const [starting,setStarting]=useState(false),[startError,setStartError]=useState("");
  const [pairing, setPairing] = useState(false);
  const [settings,setSettings] = useState(false);
  const prompt = uiText("mintbot.setupPrompt");
  async function copy() {
    try {
      await navigator.clipboard.writeText(prompt);
      toast(uiText("mintbot.setupCopied"));
    } catch (error) {
      toast(appText(String(error)));
    }
  }
  async function open() {
    if (opening) return;
    setOpening(true);
    try {
      await api.openSetupChat(prompt);
    } catch (error) {
      toast(appText(String(error)));
    } finally {
      setOpening(false);
    }
  }
  async function startLocal(){
    if(starting)return;
    setStarting(true);setStartError("");
    try{await api.deviceSettings({action:"select-host",instanceId:null});}
    catch(reason){setStartError(appText(String(reason)));}finally{setStarting(false);}
  }

  if(settings) return <section className="mintbot-setup mintbot-setup-devices">
    <div className="mintbot-setup-content">
      <button type="button" className="settings-action" onClick={()=>setSettings(false)}>{uiText("ui.MintBot.back")}</button>
      <MiBoDeviceSettings reachable={false} section="host"/>
    </div>
  </section>;
  return <section className="mintbot-setup" aria-labelledby="mintbot-setup-title">
    <div className="mintbot-setup-content">
      <MiBoPreview style={style} className="mintbot-setup-figure" />
      <h1 id="mintbot-setup-title">{uiText("mintbot.setupTitle")}</h1>
      <p role={offline || recovery ? "status" : undefined}>{paused ? uiText("mintbot.connectionPaused") : miBoRecoveryText(recovery) ?? uiText(offline ? "mintbot.linkOffline" : "mintbot.setupIntro")}</p>
      <ul className="mintbot-setup-features">
        {features.map(feature => <li key={feature}>{uiText("mintbot.setupFeature." + feature)}</li>)}
      </ul>
      <div className="mintbot-setup-actions">
        {!offline&&typeof api.deviceSettings==="function"&&<button type="button" className="settings-action" disabled={starting}
          onClick={()=>void startLocal()}>{uiText("mintbot.host.startLocal")}</button>}
        {!offline && typeof api.openSetupChat === "function" &&
          <button type="button" className="settings-action btn-accent" disabled={opening} onClick={() => void open()}>
            {uiText("mintbot.setupWithMint")}
          </button>}
        {!offline && <button type="button" className="settings-action" onClick={() => void copy()}>{uiText("mintbot.copySetupPrompt")}</button>}
        {!offline && typeof api.deviceSettings === "function" && <button type="button" className="settings-action" aria-expanded={pairing}
          onClick={() => setPairing(value => !value)}>{uiText("mintbot.connectExisting")}</button>}
        {offline && typeof api.deviceSettings === "function" && <button type="button" className="settings-action"
          onClick={() => onOpenConnection ? onOpenConnection() : setSettings(true)}>{uiText(canRestartService?"mibo.service.openSettings":"settings.workspace.host")}</button>}
      </div>
      {startError&&<p role="alert">{startError}</p>}
      {!offline && pairing && <MiBoPairingForm onDone={() => setPairing(false)} />}
    </div>
  </section>;
}
