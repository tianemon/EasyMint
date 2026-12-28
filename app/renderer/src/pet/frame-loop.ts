// Keep the automatic blink and its wake-up window on the same clock.
const period = 4620;
const peak = 4500;
const radius = 105;

export function blinkAt(time:number) {
  return Math.max(0,1-Math.abs(time%period-peak)/radius);
}

export function petFrames(reduced:MediaQueryList,active:(now:number)=>boolean,
  paint:(now:number)=>void, fps:()=>number) {
  let frame:number|undefined;
  let alarm:number|undefined;
  let disposed=false;
  let last=-Infinity;
  function cancel(){
    if(frame!==undefined)cancelAnimationFrame(frame);
    if(alarm!==undefined)window.clearTimeout(alarm);
    frame=alarm=undefined;
  }
  function wake(){
    if(disposed||document.hidden||frame!==undefined)return;
    if(alarm!==undefined)window.clearTimeout(alarm);
    alarm=undefined;
    frame=requestAnimationFrame(tick);
  }
  function tick(now:number){
    frame=undefined;
    if(disposed||document.hidden)return;
    const playing=active(now);
    const blinking=!reduced.matches&&blinkAt(now)>0;
    // Coalesce pointer events too, but never skip the final settled pose.
    if(now-last<1000/(playing?fps():30)-1){wake();return;}
    paint(now);last=now;
    if(disposed||document.hidden)return;
    if(playing||blinking){wake();return;}
    if(!reduced.matches&&frame===undefined){
      const wait=(period+peak-radius-now%period)%period;
      alarm=window.setTimeout(wake,wait);
    }
  }
  function refresh(){
    cancel();last=-Infinity;wake();
  }
  document.addEventListener("visibilitychange",refresh);
  reduced.addEventListener("change",refresh);
  return {wake,dispose(){
    disposed=true;cancel();
    document.removeEventListener("visibilitychange",refresh);
    reduced.removeEventListener("change",refresh);
  }};
}
