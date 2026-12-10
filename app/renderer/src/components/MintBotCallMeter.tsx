import { useEffect, useRef, type ReactNode } from "react";
import { uiText } from "../lib/i18n";

export const voiceMeterBars = 21;
const interval = 54;
export interface PlaybackMeter {
  readonly outputEpoch: number;
  readOutput(samples: Float32Array<ArrayBuffer>): boolean;
}
export const meterSampleSize = 1024;

/** Gain is logarithmic to make conversational (not just loud) levels readable. */
export function outputLevel(samples:Float32Array) {
  let power=0;
  for (const sample of samples) power+=sample*sample;
  const rms=Math.sqrt(power/Math.max(1,samples.length));
  return Math.min(1,Math.log1p(18*Math.max(0,rms-.003))/Math.log(7));
}

export function MintBotCallMeter({clock, playback, muteControl}:{clock:string;playback:{current:PlaybackMeter|undefined};muteControl?:ReactNode}) {
  const wave=useRef<HTMLSpanElement>(null);
  useEffect(()=>{
    const el=wave.current;
    if (!el) return;
    const bars=Array.from(el.children) as HTMLElement[];
    const samples=new Float32Array(meterSampleSize), history=new Float32Array(bars.length);
    const reduced=window.matchMedia("(prefers-reduced-motion: reduce)");
    let last=-Infinity, lastPaint=-Infinity, frame=0, envelope=0;
    let previous:PlaybackMeter|undefined, epoch:number|undefined, wasReduced=reduced.matches;
    function draw(now:number) {
      const source=playback.current, still=reduced.matches;
      const reset=source!==previous || source?.outputEpoch!==epoch || still!==wasReduced;
      if(reset||now-lastPaint >= (still?160:24)) {
        if(reset || now-last >= bars.length*interval) {
          history.fill(0);envelope=0;last=now-interval;
        }
        previous=source;epoch=source?.outputEpoch;wasReduced=still;lastPaint=now;
        const steps=Math.floor((now-last)/interval);
        if(steps>0) {
          const value=source?.readOutput(samples)?outputLevel(samples):0;
          last+=steps*interval;
          // No invented signal between samples when the window was throttled.
          const count=Math.min(steps,bars.length);
          for(let n=0;n<count;n++){
            const input=n===count-1?value:0;
            envelope+=(input-envelope)*(input>envelope ? .76 : .56);
            if(envelope<.008)envelope=0;
            history.copyWithin(0,1);
            history[history.length-1]=envelope;
          }
        }
        const fraction=Math.min(1,Math.max(0,(now-last)/interval));
        // Shift the actual output envelope continuously toward older positions on the left.
        for(const [i,bar] of bars.entries()){
          const a=history[i]!,b=history[Math.min(i+1,bars.length-1)]!;
          const height=(2+(still?0:(a+(b-a)*fraction)*29)).toFixed(1)+"px";
          if(bar.style.height!==height)bar.style.height=height;
        }
        const speaking=String((still?envelope:Math.max(...history))>.025);
        if(el!.dataset.speaking!==speaking)el!.dataset.speaking=speaking;
      }
      frame=window.requestAnimationFrame(draw);
    }
    frame=window.requestAnimationFrame(draw);
    return ()=>window.cancelAnimationFrame(frame);
  },[playback]);
  return <span className="mintbot-voice-meter">
    <span ref={wave} className="mintbot-voice-wave" aria-hidden="true">{Array.from({length:voiceMeterBars},(_,i)=><i key={i}/>)}</span>
    <span className="mintbot-voice-meter-controls">{muteControl}
      <span className="mintbot-voice-clock" role="timer" aria-live="off" aria-label={uiText("miboLive.elapsed")}>{clock}</span>
    </span>
  </span>;
}
