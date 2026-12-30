/** One visual relay for an already-published file. Never a file transfer or a read receipt. */
export type ThrowCard = {instanceId:string; generation:string; messageRef:string; fileId:string};
export type ThrowSignal = ThrowCard & {id:string};
export type ThrowStatus = "queued"|"none"|"multiple"|"unavailable"|"busy"|"duplicate";
export type Point = {x:number;y:number};
export const graspAt=720, releaseAt=1220, exitAt=1680;
export const gripSamples=11;
export type Flight = {
  start:number; origin:Point; grip:Point[]; edge:Point; demo?:string;
};
export function palmAt(points:Point[],progress:number):Point {
  const scaled=Math.max(0,Math.min(1,progress))*(points.length-1);
  const i=Math.floor(scaled),a=points[i]!,b=points[i+1]??a;
  return {x:a.x+(b.x-a.x)*(scaled-i),y:a.y+(b.y-a.y)*(scaled-i)};
}
/** All coordinates in display-local DIPs. Incoming paper slows to the hand, then accelerates on release. */
export function flightPoint(f:Flight,ms:number) {
  const grip=f.grip;
  if(ms<graspAt){
    const t=Math.max(0,ms/graspAt),p=t*t*(3-2*t);
    const a=f.origin,b=grip[0]!;
    const arch=Math.min(135,Math.min(a.y,b.y)*.62,Math.hypot(a.x-b.x,a.y-b.y)*.28);
    return {x:a.x+(b.x-a.x)*p,y:a.y+(b.y-a.y)*p-arch*Math.sin(p*Math.PI),
      scale:1-.37*p,rotation:-16*Math.sin(t*Math.PI)};
  }
  if(ms<releaseAt){
    const t=(ms-graspAt)/(releaseAt-graspAt);
    const flex=Math.sin(t*Math.PI);
    return {...palmAt(grip,t),scale:.63-.043*flex,rotation:-14*flex};
  }
  const p=Math.min(1,(ms-releaseAt)/(exitAt-releaseAt)),a=grip.at(-1)!;
  const dx=f.edge.x-a.x,dy=f.edge.y-a.y;
  // Conservation of horizontal motion, with a slight drifting roll as the
  // tile clears the fingers. Both endpoints remain exact on every display.
  const drift=Math.sign(dx)*Math.min(34,Math.abs(dx)*.22,Math.abs(dy)*.076);
  return {x:a.x+dx*p+drift*Math.sin(Math.PI*p),y:a.y+dy*p*(1.34-.34*p),
    scale:.63-.42*p,rotation:132*p+19*Math.sin(Math.PI*p)};
}
