import { createPortal } from "react-dom";
import { uiText, useUiLocale } from "../lib/i18n";
import { useEffect, useRef, useState } from "react";
import type { MintBotVoiceAlpha, VoiceCallState, VoiceCard } from "@shared/mibo-voice";
import { MiBoRtcMedia } from "../lib/mibo-rtc-voice";
import { MintBotCallMeter, meterSampleSize } from "./MintBotCallMeter";
import "./mibo-live-alpha.css";

export function MintBotLiveVoice({api,statusKey,onSettings,toolbar,showingSettings}:{api:MintBotVoiceAlpha;statusKey:string;onSettings:()=>void;toolbar:HTMLSpanElement|null;showingSettings:boolean}) {
  useUiLocale();
  const [call,setCall]=useState<VoiceCallState>();
  const [enabled,setEnabled]=useState<boolean | "local-required" | "key-required">(false);
  const [otherCall,setOtherCall]=useState<import("@shared/mibo-voice").OtherWindowCall|null>(null);
  const [otherSeconds,setOtherSeconds]=useState(0);
  useEffect(()=>{
    let request=0;
    const refresh=()=>{
      const seq=++request;
      void api.otherWindowCall?.().then(value=>{if(seq===request)setOtherCall(value);}).catch(()=>{if(seq===request)setOtherCall(null);});
    };
    const off=api.onCallPresence?.(refresh);refresh();
    return ()=>{request++;off?.();};
  },[api,statusKey]);
  useEffect(()=>{
    if(!otherCall?.connectedAt)return;
    const at=otherCall.connectedAt;
    const update=()=>setOtherSeconds(Math.max(0,Math.floor((Date.now()-at)/1000)));
    update();const tick=window.setInterval(update,1000);return ()=>window.clearInterval(tick);
  },[otherCall?.connectedAt]);
  const [starting,setStarting]=useState(false);
  const [connectedAt,setConnectedAt]=useState<number>();
  const [elapsed,setElapsed]=useState(0);
  const [muted,setMuted]=useState(false);
  const [error,setError]=useState("");
  const id=useRef<string|undefined>(undefined);
  const started=useRef(false);
  const current=useRef<MiBoRtcMedia|undefined>(undefined);
  const active=useRef(false);
  const inStart=useRef(false);
  const cancelStart=useRef(false);
  const lifecycle=useRef(0);
  const micMuted=useRef(false);
  const updateMute=(value:boolean)=>{micMuted.current=value;current.current?.setMuted(value);setMuted(value);};
  const reset=()=>{current.current?.close();current.current=undefined;started.current=false;};
  const stopCapture=()=>{
    current.current?.stopMedia();started.current=false;
  };
  useEffect(()=>{
    let accepting=true;
    active.current=true;
    lifecycle.current++;
    setCall(undefined);setError("");setStarting(false);setConnectedAt(undefined);setElapsed(0);inStart.current=false;cancelStart.current=false;updateMute(false);
    const unsubState=api.subscribe(value=>{
      if(!accepting||(!id.current&&!inStart.current))return;
      if(id.current&&value.id!==id.current)return;
      setCall(value);
      if(value.phase==="connected"&&!started.current)setConnectedAt(performance.now());
      started.current=value.phase==="connected";
      current.current?.setConnected(started.current);
      if(value.phase==="ended"){cancelStart.current=true;reset();id.current=undefined;setStarting(false);setConnectedAt(undefined);setElapsed(0);}
      if(value.phase==="finishing")stopCapture();
    });
    return ()=>{accepting=false;active.current=false;unsubState();if(id.current)void api.stop(id.current).catch(()=>{});id.current=undefined;reset();};
  },[api,statusKey]);
  useEffect(()=>{
    if(showingSettings)return;
    let current=true;
    void api.available().then(value=>{if(current)setEnabled(value);}).catch(()=>{if(current)setEnabled(false);});
    return ()=>{current=false;};
  },[api,statusKey,showingSettings]);
  const stop=()=>{cancelStart.current=true;stopCapture();if(id.current)void api.stop(id.current).catch(()=>{});};
  async function start(){
    const boundary=lifecycle.current;
    if(inStart.current)return;
    inStart.current=true;cancelStart.current=false;
    setCall(undefined);setError("");setStarting(true);updateMute(false);
    let key:string|undefined;
    try{
      if(!active.current||boundary!==lifecycle.current||cancelStart.current)return;
      const result=await api.start();
      if("status" in result){
        if(active.current&&boundary===lifecycle.current&&!cancelStart.current)onSettings();
        return;
      }
      const {id:value,provider}=result;key=value;
      if(!active.current||boundary!==lifecycle.current||cancelStart.current){void api.stop(value).catch(()=>{});return;}
      id.current=value;
      const stale=()=>!active.current||boundary!==lifecycle.current||cancelStart.current||id.current!==value;
      const ended=()=>{if(id.current===value)stop();};
      const capture=await navigator.mediaDevices.getUserMedia({audio:{channelCount:1,echoCancellation:true,noiseSuppression:true}});
      if(stale()){capture.getTracks().forEach(track=>track.stop());return;}
      let context:AudioContext|undefined;
      let resources:MiBoRtcMedia;
      try{
        context=new AudioContext();
        resources=new MiBoRtcMedia(value,api.rtc,capture,context,meterSampleSize,ended,()=>{
          if(!stale())setError(uiText("miboLive.rtcPlaybackFailed"));
        },provider);
      }catch(error){
        capture.getTracks().forEach(track=>track.stop());void context?.close().catch(()=>{});
        throw error;
      }
      current.current=resources;
      resources.setMuted(micMuted.current);resources.setConnected(started.current);
      await context.resume();
      if(!stale())await resources.connect();
    }catch(e){if(key)void api.stop(key).catch(()=>{});if(boundary===lifecycle.current){reset();id.current=undefined;if(active.current){setCall(undefined);setConnectedAt(undefined);setElapsed(0);if(!cancelStart.current)setError((e as Error).message);}}}
    finally{if(boundary===lifecycle.current){inStart.current=false;if(active.current){setStarting(false);}}}
  }
  const phase=call?.phase;
  useEffect(()=>{
    if(phase!=="connected"||connectedAt===undefined)return;
    const update=()=>setElapsed(Math.max(0,Math.floor((performance.now()-connectedAt)/1000)));
    update();
    const tick=window.setInterval(update,200);
    return ()=>window.clearInterval(tick);
  },[phase,connectedAt]);
  if(otherCall && !starting && !id.current) {
    const label=uiText("miboLive.otherWindow");
    return toolbar && createPortal(<span className="mibo-passive-call" role="status" title={label}>{label}
      {otherCall.connectedAt && <time>{String(Math.floor(otherSeconds/60)).padStart(2,"0")}:{String(otherSeconds%60).padStart(2,"0")}</time>}
    </span>,toolbar);
  }
  if(!enabled&&!call&&!starting)return null;
  const isOpen=starting||phase==="connecting"||phase==="connected"||phase==="finishing";
  const connecting=phase!=="connected"&&phase!=="finishing"&&phase!=="ended"&&(starting||phase==="connecting");
  const showTimer=connectedAt!==undefined&&(phase==="connected"||phase==="finishing");
  const clock=String(Math.floor(elapsed/60)).padStart(2,"0")+":"+String(elapsed%60).padStart(2,"0");
  const action=isOpen?"miboLive.hangUp":enabled==="key-required"?"miboLive.configure":"miboLive.start";
  const actionName=uiText(action);
  const hint=enabled==="local-required"&&!isOpen?uiText("miboLive.localRequired"):
    enabled===true&&!isOpen?actionName+"\n"+uiText("miboLive.disclosure"):actionName;
  // Keep lifecycle diagnostics on the existing action; never raise a toast or an automatic dialog.
  const diagnostic=error||call?.error||(call?.phase==="connected"&&call.notice?.kind==="resultWaitTimedOut"?uiText("miboLive.resultWaitTimedOut"):undefined);
  const muteControl=phase==="connected"?<button type="button" className="mintbot-voice-mute-button"
      aria-label={uiText("miboLive.muteMicrophone")} aria-pressed={muted}
      title={uiText(muted?"miboLive.unmuteMicrophone":"miboLive.muteMicrophone")} onClick={()=>updateMute(!micMuted.current)}>
      <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor"
        strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M12 19v3"/><path d="M15 9.34V5a3 3 0 0 0-5.68-1.33"/><path d="M16.95 16.95A7 7 0 0 1 5 12v-2"/>
        <path d="M18.89 13.23A7 7 0 0 0 19 12v-2"/><path d="m2 2 20 20"/><path d="M9 9v3a3 3 0 0 0 5.12 2.12"/>
      </svg>
    </button>:undefined;
  return toolbar&&createPortal(<span className="mintbot-voice-phone-anchor"><button type="button" className="sb-menu-btn mintbot-voice-toolbar-button"
      title={diagnostic?actionName+"\n"+diagnostic:hint} aria-label={actionName} aria-description={diagnostic||undefined} data-active={isOpen||undefined}
      disabled={phase==="finishing"||enabled==="local-required"&&!isOpen}
      onClick={isOpen?stop:enabled==="key-required"?onSettings:()=>void start()}>
      <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
        strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        {/* 放平后横向更宽，给听筒两端的描边留出空间。 */}
        <g transform={isOpen?"rotate(135 12 12) translate(3.12 3.12) scale(.74)":"translate(1.2 1.2) scale(.9)"}>
        <path d="M13.832 16.568a1 1 0 0 0 1.213-.303l.355-.465A2 2 0 0 1 17 15h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2A18 18 0 0 1 2 4a2 2 0 0 1 2-2h3a2 2 0 0 1 2 2v3a2 2 0 0 1-.8 1.6l-.468.351a1 1 0 0 0-.292 1.233 14 14 0 0 0 6.392 6.384" />
        </g>
      </svg>
    </button>{connecting&&<span className="mintbot-voice-meter" data-state="connecting" role="status">
      <svg className="mintbot-voice-connect-spinner" aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"><path d="M12 3a9 9 0 1 1-9 9"/></svg>
      {uiText("miboLive.connecting")}</span>}{showTimer&&<MintBotCallMeter clock={clock} playback={current} muteControl={muteControl}/>}</span>,toolbar);
}


const noVoiceCards: VoiceCard[] = [];
export function useMintBotVoiceCards(api:MintBotVoiceAlpha|undefined,generation:string|undefined,instanceId:string|undefined,onChange?: (fn:()=>void)=>()=>void) {
  const [snapshot,setSnapshot]=useState<{generation:string;instanceId:string;cards:VoiceCard[]}>();
  useEffect(()=>{
    if(!api||!generation||!instanceId)return;
    let live=true, requested=0, applied=0;
    const refresh=()=>{
      const sequence=++requested;
      void api.calls().then(cards=>{
        if(!live||sequence<=applied)return;
        applied=sequence;
        setSnapshot({generation,instanceId,cards:cards.filter(c=>c.completed&&typeof c.complete==="boolean")});
      }).catch(()=>{/* Keep the last confirmed snapshot if the host is temporarily unavailable. */});
    };
    refresh();
    const off=api.subscribe(state=>{if(state.phase==="ended")refresh();});
    const offChange=onChange?.(refresh);
    return ()=>{live=false;off();offChange?.();};
  },[api,generation,instanceId,onChange]);
  return instanceId&&snapshot?.instanceId===instanceId&&snapshot.generation===generation?snapshot.cards:noVoiceCards;
}
export { MintBotVoiceCard } from "./MintBotVoiceSummaryCard";
