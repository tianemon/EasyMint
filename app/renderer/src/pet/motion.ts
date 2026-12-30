// Normalized, seekable beats. Hold/repeat/preview all sample the same trajectory.
export function ramp(t:number,from:number,to:number){
  const u=Math.max(0,Math.min(1,(t-from)/(to-from)));
  return u*u*(3-2*u);
}
export function pulse(t:number,a:number,b:number,c:number,d:number){
  return ramp(t,a,b)-ramp(t,c,d);
}

/** Shape-preserving cubic interpolation. Keys are [time, ...channels].
 * A change of direction brakes to rest. Passing keys retain their velocity. */
export function motionTrack(keys:readonly (readonly number[])[]){
  const n=keys.length-1, width=keys[0]!.length;
  const tangent=keys.map((key,i)=>key.map((v,j)=>{
    if(!j||!i||i===n)return 0;
    const prev=keys[i-1]!,next=keys[i+1]!;
    const a=(v-prev[j]!)/(key[0]!-prev[0]!),b=(next[j]!-v)/(next[0]!-key[0]!);
    return a*b>0?2*a*b/(a+b):0;
  }));
  return (t:number,out:number[])=>{
    let i=0;
    while(i<n-1&&t>keys[i+1]![0]!)i++;
    const a=keys[i]!,b=keys[i+1]!,dt=b[0]!-a[0]!,u=Math.max(0,Math.min(1,(t-a[0]!)/dt));
    const h=u*u*(3-2*u),v=u*(1-u)*dt;
    for(let j=1;j<width;j++){
      out[j-1]=a[j]!+(b[j]!-a[j]!)*h+v*((1-u)*tangent[i]![j]!-u*tangent[i+1]![j]!);
    }
  };
}
