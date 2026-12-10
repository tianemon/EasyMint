// @vitest-environment happy-dom
import {it,expect,vi} from "vitest";
import {startVoiceCapture} from "./voice-capture";
it("starts on first retained PCM, not AudioContext.resume or a volume threshold",async()=>{
  let deliver!:(v:Float32Array|null)=>void, resumed!:(v?:void)=>void;
  const up=new Promise<void>(resolve=>resumed=resolve),stop=vi.fn();
  vi.stubGlobal("navigator",{mediaDevices:{getUserMedia:async()=>({getTracks:()=>[{stop,addEventListener(){},removeEventListener(){}}]})}});
  vi.stubGlobal("AudioContext",class{audioWorklet={addModule:async()=>{}};createMediaStreamSource(){return{connect:(node:unknown)=>node,disconnect(){}};}async resume(){resumed();}async close(){}});
  vi.stubGlobal("AudioWorkletNode",class{port={onmessage:(_e:unknown)=>{},close(){},postMessage:()=>deliver(null)};constructor(){deliver=v=>this.port.onmessage({data:v});}connect(){return this;}disconnect(){}});
  try{
    let ready=false;const start=startVoiceCapture(new AbortController().signal,()=>{},()=>{}).then(c=>{ready=true;return c;});await up;await Promise.resolve();
    expect(ready).toBe(false);deliver(new Float32Array(0));await Promise.resolve();expect(ready).toBe(false);
    deliver(new Float32Array([0,0,0]));const capture=await start;expect(capture.level()).toBe(0);
    expect((await capture.stop())?.byteLength).toBe(50);expect(stop).toHaveBeenCalledOnce();
  }finally{vi.unstubAllGlobals();}
});

it("cancels an initialized graph with no PCM without returning a ready microphone",async()=>{
  let graphUp!:(v?:void)=>void;const resumed=new Promise<void>(resolve=>graphUp=resolve);
  const stop=vi.fn(),close=vi.fn(async()=>{});
  vi.stubGlobal("navigator",{mediaDevices:{getUserMedia:async()=>({getTracks:()=>[{stop,addEventListener(){},removeEventListener(){}}]})}});
  vi.stubGlobal("AudioContext",class{audioWorklet={addModule:async()=>{}};createMediaStreamSource(){return{connect:(node:unknown)=>node,disconnect(){}};}async resume(){graphUp();}close=close;});
  vi.stubGlobal("AudioWorkletNode",class{port={onmessage:(_e:unknown)=>{},close(){}};connect(){return this;}disconnect(){}});
  const abort=new AbortController();
  try{const started=startVoiceCapture(abort.signal,()=>{},()=>{});await resumed;abort.abort();
    await expect(started).rejects.toMatchObject({name:"AbortError"});expect(stop).toHaveBeenCalledOnce();expect(close).toHaveBeenCalledOnce();
  }finally{vi.unstubAllGlobals();}
});
