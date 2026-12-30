import {paper} from "./paper";
import {ramp,pulse} from "./motion";
import {screenPetContact,secondPalmContact} from "@shared/mibo-screen-effect";
import {hammerRig} from "./iron-hammer";
import {
  CircleGeometry, DoubleSide, Euler, Group, Mesh, MeshBasicMaterial,
  Quaternion, RingGeometry, Shape, ShapeGeometry, Vector3, type Object3D,
} from "three";

// Only synthetic geometry under the actor's scene. No desktop capture, file names,
// window changes or extra animation clocks. Seeking and cancellation use the same path.
function flat(color:number){
  return new MeshBasicMaterial({color,side:DoubleSide,transparent:true,depthWrite:false});
}
function shape(g:Group,points:number[][],color:number,z=0){
  const path=new Shape();
  points.forEach(([x=0,y=0],i)=>i?path.lineTo(x,y):path.moveTo(x,y));
  path.closePath();
  const tile=new Mesh(new ShapeGeometry(path),flat(color));
  tile.position.z=z;
  tile.renderOrder=5+Math.round(z*100);
  g.add(tile);
  return tile;
}
function stroke(g:Group,x:number,y:number,x2:number,y2:number,width:number,color:number,z=0){
  const d=Math.hypot(x2-x,y2-y)||1;
  const u=width*.5*(y2-y)/d,v=width*.5*(x-x2)/d;
  return shape(g,[[x+u,y+v],[x2+u,y2+v],[x2-u,y2-v],[x-u,y-v]],color,z);
}
function reflections(){
  const group=new Group();
  // A passing specular streak makes the imaginary pane legible without a rectangle.
  const glints=[stroke(group,-1.3,-1.65,.9,1.65,.17,0xf0ffff),
    stroke(group,-.77,-1.45,1.1,1.36,.048,0xffffff)];
  return {group,glints};
}

function pressMarks(){
  const group=new Group();
  const rim=new Mesh(new RingGeometry(.421,.451,28,1,.28,Math.PI*1.37),flat(0xe4faff));
  const spot=new Mesh(new CircleGeometry(.34,24),flat(0xcaf5ff));
  group.add(rim,spot);
  stroke(group,-.49,.08,-.13,.53,.052,0xffffff,.02);
  stroke(group,-.36,.06,-.16,.29,.026,0xffffff,.02);
  return {group,rim,spot};
}

function arm(hand:Object3D,side:number){
  const lower=hand.parent!,upper=lower.parent!;
  const q=new Quaternion(),e=new Quaternion(),unit=new Vector3(),inverse=new Quaternion();
  const up=lower.position.clone().normalize(),low=hand.position.clone().normalize();
  // Local rotations from the current authored pose; the rig resets them every frame.
  return (weight:number,angle:number,out:number,reach:number)=>{
    q.setFromUnitVectors(up,unit.set(side*out,-.59+angle,.56).normalize());
    e.setFromUnitVectors(low,unit.set(side*reach,.33+angle,.54).normalize().applyQuaternion(inverse.copy(q).invert()));
    upper.quaternion.slerp(q,weight);
    lower.quaternion.slerp(e,weight);
  };
}

export function makePetGags(stage:Group,handL:Object3D,handR:Object3D,head:Object3D){
  const root=new Group();root.name="MiBo visual gags";stage.add(root);
  let card:ReturnType<typeof paper>|undefined,hammer:ReturnType<typeof hammerRig>|undefined;
  let pane:ReturnType<typeof reflections>|undefined;
  let marks:ReturnType<typeof pressMarks>[]|undefined;
  const hands=[handR,handL];
  const tilt=new Euler(),wrist=new Quaternion(),local=new Quaternion();
  const arms=hands.map((hand,i)=>arm(hand,i?1:-1));
  const palm=(hand:Object3D)=>stage.worldToLocal(hand.localToWorld(new Vector3(0,-.12,.045)));
  const model=(()=>{let o=head;while(o.parent&&o.parent!==stage)o=o.parent;return o;})();
  const scale=model.scale.clone(),origin=model.position.clone();
  let pressed=false;
  const impact=()=>hammer?.prop.visible?hammer.contact():undefined;
  const animate=(rip:number,hit:number,glass:number,force:number)=>{
    if(pressed){
      model.scale.copy(scale);model.position.copy(origin);model.updateMatrixWorld(true);pressed=false;
    }
    root.visible=!!(rip||hit||glass);
    for(const item of root.children)item.visible=false;
    if(!root.visible)return;
    if(rip){
      if(!card){card=paper();root.add(card.group);}
      card.group.visible=true;
      const split=ramp(rip,screenPetContact.tear,.49);
      const grab=pulse(rip,.015,.18,.57,.8);
      arms.forEach((pose,i)=>pose(grab,-.089+.146*split*(i?1:-1),.196+.21*split,-.171+.59*split));
      card.animate(rip,palm(handR),palm(handL));
    }else if(hit){
      if(!hammer){hammer=hammerRig(stage,handL);root.add(hammer.prop);}
      hammer.animate(hit,force);
    }else{
      if(!pane){pane=reflections();root.add(pane.group);}
      const reflection=pulse(glass,.195,.27,.53,.69);
      pane.group.visible=reflection>0;
      pane.group.position.set(-3.35+5.64*ramp(glass,.195,.69),8.2,4.5);
      for(const glint of pane.glints)glint.material.opacity=.154*reflection;
      if(!marks){marks=[pressMarks(),pressMarks()];for(const mark of marks)root.add(mark.group);}
      const peak=pulse(glass,.04,.22,.71,.945),climb=pulse(glass,.33,.56,.65,.875);
      model.scale.copy(scale).multiplyScalar(1+(.09+.05*force)*peak);
      model.position.set(origin.x+.14*climb,origin.y+.21*climb,origin.z+.24*peak);
      pressed=true;
      marks.forEach(({group,rim,spot},i)=>{
        const start=i?screenPetContact.tap:secondPalmContact,pressure=pulse(glass,start,start+.055,.695+i*.06,.79+i*.06);
        const hold=pulse(glass,start-.155,start,.71+i*.045,.96);
        const glide=pulse(glass,.296+i*.08,.462+i*.08,.588+i*.075,.846);
        const angle=.304+.131*glide*(i?1:-.41)-.094*ramp(glass,.63,.803);
        arms[i]!(hold,angle,.241+.052*glide,.189-.075*glide);
        const hand=hands[i]!,sign=i?1:-1;
        hand.parent!.getWorldQuaternion(local).invert();
        wrist.setFromEuler(tilt.set(0,Math.PI*.5*sign,Math.PI-.18*sign,"ZYX")).premultiply(local);
        hand.quaternion.slerp(wrist,hold);
        group.position.set(0,-.252,.044);
        stage.worldToLocal(hand.localToWorld(group.position));
        group.position.z+=.23;
        group.rotation.z=-.24*sign;
        group.visible=pressure>0;
        group.children.forEach(item=>{if(item instanceof Mesh&&item!==rim&&item!==spot)item.material.opacity=pressure;});
        const tap=pulse(glass,start,start+.05,start+.065,start+.13);
        group.scale.set(.866+.27*tap+.089*climb,1.07+.04*climb-.115*tap,1);
        rim.material.opacity=(.27+.41*tap)*pressure;spot.material.opacity=.09*pressure;
      });
    }
    stage.updateMatrixWorld(true);
  };
  function contact(kind:"fracture"|"tap"|"tear",second=false){
    if(kind==="fracture")return impact();
    if(kind==="tap")return marks?.[second?0:1]?.group.getWorldPosition(new Vector3());
    return card?.contact();
  }
  return {animate,impact,contact};
}
