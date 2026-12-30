import type {Bone} from "three";
import type {Pose} from "./score";

/** The same pose at any playback offset must give the same hair and fabric.
 * No unbounded spring integration or stale velocity after a seek/interruption. */
export function secondaryMotion(bones:Map<string,Bone>){
  const chain=(...keys:string[])=>keys.map(key=>bones.get(key)).filter((v):v is Bone=>!!v);
  const pony=chain("Pony1","Pony2","Pony3");
  const braid=chain("Braid2","Braid3","Braid4","Braid5");
  const tail=chain("Tail1","Tail2","Tail3","Tail4","Tail5","Tail6");
  const fringe=chain("LocksR","LocksL","Nape");
  const hems=chain("HemR","HemL","HemBackR","HemBackL","ClothR","ClothL");
  return (p:Pose)=>{
    const trailing=p.follow,side=p.weight+.54*p.turn;
    const pitch=.52*p.bow+.37*p.nod+.32*p.lean;
    const swing=trailing+.31*side+.22*p.tilt;
    const drop=p.stamp+.27*p.lift+.3*p.brace;
    for(const [i,b] of pony.entries()){
      const w=i*.5;
      b.rotation.set(.058*swing-.069*pitch,.064*side-.065*w*trailing,
        (.072+.048*w)*swing-.048*drop+.022*p.breath);
    }
    for(const [i,b] of braid.entries()){
      const w=i/3;
      b.rotation.set(-.047*pitch+.041*w*trailing,.027*side,.047*swing-.031*drop);
    }
    for(const [i,b] of tail.entries()){
      const w=i/5;
      b.rotation.set(.028*pitch+.036*p.breath,
        .064*side-.092*w*trailing,.064*trailing+.036*(p.smile-p.sad)+.027*p.breath-.026*w*side);
    }
    for(const b of fringe)b.rotation.set(-.09*pitch+.04*drop,.056*side,.095*swing);
    for(const [i,b] of hems.entries()){
      const sign=i%2?1:-1,rest=1-p.seat;
      b.rotation.set(rest*((i<2?-.033:.026)*drop+.022*pitch),-.023*side*rest,
        rest*(.025*swing+sign*.019*drop));
    }
  };
}
