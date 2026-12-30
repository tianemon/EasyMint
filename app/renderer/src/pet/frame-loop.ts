import {blinkAt,idleDelay} from "./idle";
export {blinkAt} from "./idle";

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
    const sleep=idleDelay(now);
    const accent=!reduced.matches&&sleep===0;
    const rate=playing?fps():accent&&blinkAt(now)===0?20:30;
    // Coalesce pointer events too, but never skip the final settled pose.
    if(now-last<1000/rate-1){wake();return;}
    paint(now);last=now;
    if(disposed||document.hidden)return;
    if(playing||accent){wake();return;}
    if(!reduced.matches&&frame===undefined){
      alarm=window.setTimeout(wake,Math.ceil(sleep));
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
