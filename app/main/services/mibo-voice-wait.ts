// A single foreground handoff owns the audible waiting cue. This clock is
// independent of both host acceptance and result polling (either RPC may stall).
export function waitingForVoiceResult(ready:()=>boolean,speak:()=>void){
  let stopped=false;
  const limit=Date.now()+90_000;
  const tick=()=>{
    if(stopped||Date.now()>=limit)return;
    const quiet=ready();
    if(quiet)speak();
    if(!stopped)timer=setTimeout(tick,quiet?10000:1000);
  };
  let timer=setTimeout(tick,5000);
  return ()=>{stopped=true;clearTimeout(timer);};
}
