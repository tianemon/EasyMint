// @vitest-environment happy-dom
import {afterEach,expect,it,vi} from "vitest";
import {MiBoRtcMedia,waitForIce} from "./mibo-rtc-voice";
import type {MiBoRtcBridge} from "@shared/mibo-voice";

afterEach(()=>vi.unstubAllGlobals());

it.each(["openai","qwen"] as const)("%s negotiates media, waits for Start, and routes transcript events on one channel only",async(provider)=>{
  let peer!:FakePeer;
  const channel={readyState:"open",send:vi.fn(),close:vi.fn(),
    onopen:(()=>{}) as ()=>void,onclose:(()=>{}) as ()=>void,onerror:(()=>{}) as ()=>void,onmessage:((_event:{data:string})=>{})};
  const operations:string[]=[];
  const playback={autoplay:false,srcObject:null,play:vi.fn(async()=>{}),pause:vi.fn()};
  vi.stubGlobal("Audio",class {constructor(){return playback;}});
  vi.stubGlobal("MediaStream",class {constructor(readonly tracks:unknown[]){}});
  const output={connect:vi.fn(),disconnect:vi.fn()};
  class FakePeer extends EventTarget {
    localDescription?:{sdp:string};
    iceGatheringState:RTCIceGatheringState="gathering";
    addTrack=vi.fn();
    addTransceiver=vi.fn();
    ontrack?: (event: {track:{kind:string}; streams:unknown[]})=>void;
    createOffer=vi.fn(async()=>({type:"offer",sdp:"initial"}));
    setLocalDescription=vi.fn(async()=>{this.localDescription={sdp:"initial"};operations.push("local");});
    setRemoteDescription=vi.fn(async(value:RTCSessionDescriptionInit)=>{operations.push(value.sdp??"");});
    createDataChannel=vi.fn(()=>channel);
    close=vi.fn();
  }
  vi.stubGlobal("RTCPeerConnection",function(){ peer=new FakePeer(); return peer; });
  const track={enabled:true,addEventListener:vi.fn(),stop:vi.fn()};
  const stream={getAudioTracks:()=>[track],getTracks:()=>[track]} as unknown as MediaStream;
  const analyser={fftSize:0,disconnect:vi.fn()};
  const context={createAnalyser:()=>analyser,createMediaStreamSource:vi.fn(()=>output),close:vi.fn(async()=>{})} as unknown as AudioContext;
  let command!:(id:string,raw:string|null)=>void;
  const unsubscribe=vi.fn(), signal=vi.fn();
  const bridge:MiBoRtcBridge={signal,commands:cb=>{command=cb;return unsubscribe;},
    offer:vi.fn(async(_id,sdp)=>{operations.push(sdp);return "answer";})};
  const onPlaybackError=vi.fn();
  const media=new MiBoRtcMedia("id",bridge,stream,context,1024,vi.fn(),onPlaybackError,provider);
  if(provider==="qwen")expect(peer.addTransceiver).toHaveBeenCalledExactlyOnceWith("video",{direction:"recvonly"});
  else expect(peer.addTransceiver).not.toHaveBeenCalled();
  expect(peer.createDataChannel).toHaveBeenCalledWith("oai-events");
  expect(track.enabled).toBe(false);
  const connected=media.connect();
  await Promise.resolve();
  await Promise.resolve();
  expect(bridge.offer).not.toHaveBeenCalled();
  peer.localDescription={sdp:"offer-with-candidates"};
  peer.iceGatheringState="complete";peer.dispatchEvent(new Event("icegatheringstatechange"));
  await connected;
  expect(operations).toEqual(["local","offer-with-candidates","answer"]);
  channel.onopen();
  expect(signal).toHaveBeenCalledWith("id","ready");
  expect(track.enabled).toBe(false);
  media.setConnected(true);
  expect(track.enabled).toBe(true);
  media.setMuted(true);
  expect(track.enabled).toBe(false);
  const remoteTrack={kind:"audio"};
  peer.ontrack?.({track:remoteTrack,streams:[]});
  expect(playback.srcObject).toMatchObject({tracks:[remoteTrack]});
  expect(playback.play).toHaveBeenCalledOnce();
  expect(output.connect).toHaveBeenCalledExactlyOnceWith(analyser);
  playback.play.mockRejectedValueOnce(new Error("audio blocked"));
  peer.ontrack?.({track:remoteTrack,streams:[]});
  await Promise.resolve();
  expect(onPlaybackError).toHaveBeenCalledOnce();
  media.stopMedia();
  expect(playback.pause).toHaveBeenCalledOnce();
  expect(playback.srcObject).toBeNull();
  expect(track.stop).toHaveBeenCalledOnce();
  expect(peer.close).not.toHaveBeenCalled();
  command("other","ignored");
  if(provider==="openai"){
    command("id",'{"type":"session.close"}');
    expect(channel.send).toHaveBeenCalledExactlyOnceWith('{"type":"session.close"}');
  }else expect(channel.send).not.toHaveBeenCalled();
  channel.onmessage({data:'{"type":"session.output_transcript.delta"}'});
  if(provider==="openai")expect(signal).toHaveBeenCalledWith("id","message",'{"type":"session.output_transcript.delta"}');
  else expect(signal.mock.calls.some(([,kind])=>kind==="message")).toBe(false);
  media.close();media.close();
  expect(unsubscribe).toHaveBeenCalledOnce();expect(peer.close).toHaveBeenCalledOnce();
});

it("cancels ICE collection on hang-up",async()=>{
  const peer=Object.assign(new EventTarget(),{iceGatheringState:"gathering"}) as unknown as RTCPeerConnection;
  const cancel=new AbortController();
  const pending=waitForIce(peer,cancel.signal);
  cancel.abort();
  await expect(pending).rejects.toThrow(/取消|cancelled/i);
});
