import type {MiBoRtcBridge} from "@shared/mibo-voice";
import {uiText} from "./i18n";

export async function waitForIce(peer:RTCPeerConnection,signal:AbortSignal):Promise<void>{
  if(signal.aborted)throw new Error(uiText("miboLive.rtcCanceled"));
  if(peer.iceGatheringState==="complete")return;
  await new Promise<void>((resolve,reject)=>{
    const timer=window.setTimeout(()=>complete(new Error(uiText("miboLive.rtcIceTimeout"))),10000);
    function complete(error?:Error){
      window.clearTimeout(timer);
      peer.removeEventListener("icegatheringstatechange",onState);
      signal.removeEventListener("abort",onAbort);
      if(error)reject(error);else resolve();
    }
    const onState=()=>{if(peer.iceGatheringState==="complete")complete();};
    const onAbort=()=>complete(new Error(uiText("miboLive.rtcCanceled")));
    peer.addEventListener("icegatheringstatechange",onState);
    signal.addEventListener("abort",onAbort,{once:true});
    onState();
  });
}

/** The RTC media connection is separate from the existing MiBo session. */
export class MiBoRtcMedia {
  private readonly peer:RTCPeerConnection;
  private readonly channel:RTCDataChannel;
  private readonly observer:AnalyserNode;
  private readonly playback=new Audio();
  private readonly cancel=new AbortController();
  private readonly unsubscribe:()=>void;
  private remote?:MediaStreamAudioSourceNode;
  private closing=false;
  private disposed=false;
  private working=false;
  private muted=false;
  private lost=false;
  outputEpoch=0;
  private lastPlaying=-Infinity;
  constructor(
    private readonly id:string,private readonly bridge:MiBoRtcBridge,
    private readonly capture:MediaStream,private readonly context:AudioContext, sampleCount:number,
    private readonly onEnded:()=>void, private readonly onPlaybackError:()=>void,provider:"openai"|"qwen"="openai",
  ){
    this.peer=new RTCPeerConnection();
    try{localStorage.removeItem("em.mibo.desktop-openai-media");}catch{/* storage may be unavailable */}
    this.playback.autoplay=true;
    this.observer=context.createAnalyser();
    this.observer.fftSize=sampleCount;
    for(const track of capture.getAudioTracks()){
      track.enabled=false;
      track.addEventListener("ended",()=>{if(!this.closing)this.onEnded();},{once:true});
      this.peer.addTrack(track,capture);
    }
    if(provider==="qwen")this.peer.addTransceiver("video",{direction:"recvonly"}); // BaiLian requires m=video, not camera capture.
    this.channel=this.peer.createDataChannel("oai-events");
    this.channel.onopen=()=>bridge.signal(id,"ready");
    this.channel.onmessage=event=>{
      if(provider==="openai"&&typeof event.data==="string"&&event.data.length<=256*1024)bridge.signal(id,"message",event.data);
    };
    this.channel.onclose=()=>this.disconnect();
    this.channel.onerror=()=>this.disconnect();
    this.peer.onconnectionstatechange=()=>{
      if(this.peer.connectionState==="failed"||this.peer.connectionState==="closed")this.disconnect();
    };
    this.peer.ontrack=event=>{
      if(this.closing||event.track.kind!=="audio")return;
      this.remote?.disconnect();
      // Play the negotiated track directly; Web Audio only drives the meter.
      const stream=new MediaStream([event.track]);
      this.playback.srcObject=stream;
      void this.playback.play().catch(()=>{
        if(!this.closing&&this.playback.srcObject===stream)this.onPlaybackError();
      });
      this.remote=context.createMediaStreamSource(stream);
      this.remote.connect(this.observer);
    };
    this.unsubscribe=bridge.commands((call,command)=>{
      if(call!==id)return;
      if(command===null){this.close();return;}
      if(this.channel.readyState==="open"){try{this.channel.send(command);}catch{this.disconnect();}}
    });
  }
  private disconnect(){
    if(this.disposed||this.lost)return;
    this.lost=true;
    this.stopMedia();
    this.bridge.signal(this.id,"closed");
  }
  async connect(){
    const description=await this.peer.createOffer();
    await this.peer.setLocalDescription(description);
    await waitForIce(this.peer,this.cancel.signal);
    const sdp=this.peer.localDescription?.sdp;
    if(!sdp)throw new Error(uiText("miboLive.rtcNoOffer"));
    const answer=await this.bridge.offer(this.id,sdp);
    if(this.cancel.signal.aborted)throw new Error(uiText("miboLive.rtcCanceled"));
    await this.peer.setRemoteDescription({type:"answer",sdp:answer});
  }
  setConnected(value:boolean){this.working=value;this.refreshMic();}
  setMuted(value:boolean){this.muted=value;this.refreshMic();}
  private refreshMic(){for(const track of this.capture.getAudioTracks())track.enabled=this.working&&!this.closing&&!this.muted;}
  readOutput(samples:Float32Array<ArrayBuffer>){
    if(!this.remote||this.closing||this.context.state!=="running")return false;
    this.observer.getFloatTimeDomainData(samples);
    const now=performance.now();
    if(now-this.lastPlaying>=240&&samples.some(value=>Math.abs(value)>.012)){
      this.lastPlaying=now;this.bridge.signal(this.id,"playing");
    }
    return true;
  }
  /** Hang-up stops audio now, but leaves events alive for final transcript and session.closed. */
  stopMedia(){
    if(this.closing)return;
    this.closing=true;this.outputEpoch++;this.cancel.abort();
    this.capture.getTracks().forEach(track=>track.stop());
    this.playback.pause();this.playback.srcObject=null;
    this.remote?.disconnect();this.remote=undefined;
    this.observer.disconnect();
    void this.context.close().catch(()=>{});
  }
  close(){
    if(this.disposed)return;
    this.disposed=true;
    this.stopMedia();
    this.unsubscribe();this.channel.close();this.peer.close();
  }
}
