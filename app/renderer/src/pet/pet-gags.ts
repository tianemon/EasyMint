import {screenPetContact} from "@shared/mibo-screen-effect";
import {
  CircleGeometry, CylinderGeometry, DoubleSide, Group, Mesh, MeshBasicMaterial, MeshStandardMaterial,
  Quaternion, RingGeometry, Shape, ShapeGeometry, Vector3, type Object3D,
} from "three";

// Only synthetic geometry under the actor's scene. No desktop capture, file names,
// window changes or extra animation clocks. Seeking and cancellation use the same path.
function ramp(x:number,a:number,b:number){
  const t=Math.max(0,Math.min(1,(x-a)/(b-a)));
  return t*t*(3-2*t);
}
function pulse(x:number,a:number,b:number,c:number,d:number){
  return ramp(x,a,b)-ramp(x,c,d);
}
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
function paper(){
  const group=new Group();
  const halves=[-1,1].map(s=>{
    const g=new Group();
    const seam=[[0,.78],[-.09,.43],[.085,.18],[-.08,-.05],[.08,-.37],[0,-.78]];
    shape(g,[...seam,[s*.65,-.78],[s*.8,-.63],[s*.8,.63],[s*.65,.78]],0xfaf3e7);
    shape(g,[[s*.11,.5],[s*.55,.5],[s*.55,-.23],[s*.11,-.23]],0x637cdb,.02);
    shape(g,[[s*.11,.25],[s*.37,.25],[s*.37,-.06],[s*.11,-.06]],0xe0eaff,.04);
    stroke(g,.13*s,-.47,.52*s,-.47,.078,0x49527a,.03);
    if(s<0)shape(g,[[-.94,-.69],[-.72,-.39],[-.85,-.39],[-.43,-.15],[-.46,-.54],[-.57,-.46],[-.87,-.76]],0x3a4c95,.05);
    group.add(g);
    return g;
  });
  const confetti=Array.from({length:10},(_,i)=>shape(group,[[0,.105],[.11,-.025],[-.07,-.11]],i%2?0x91b2ed:0xffecb0,.07));
  return {group,halves,confetti};
}

function mallet(){
  const group=new Group();
  // Chunky fairground mallet with chamfered gold collars, not a real tool.
  function barrel(x:number,y:number,r:number,length:number,color:number,horizontal=true){
    const mesh=new Mesh(new CylinderGeometry(r,r,length,24),new MeshStandardMaterial({color,roughness:.55}));
    if(horizontal)mesh.rotation.z=Math.PI/2;
    mesh.position.set(x,y,0);group.add(mesh);
  }
  barrel(0,.66,.133,2.45,0xd69555,false);
  barrel(0,-.34,.17,.56,0x784461,false);
  barrel(0,1.84,.51,1.65,0xc63f53);
  for(const side of [-1,1]){
    barrel(.62*side,1.84,.545,.17,0xffce66);
    barrel(.85*side,1.84,.59,.30,0x66384f);
    barrel(1.01*side,1.84,.505,.06,0xffa65f);
  }
  shape(group,[[0,2.18],[.11,1.94],[.34,1.84],[.11,1.74],[0,1.5],[-.11,1.74],[-.34,1.84],[-.11,1.94]],0xffeab0,.53);
  return group;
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
  const rim=new Mesh(new RingGeometry(.425,.47,32),flat(0xe4faff));
  const spot=new Mesh(new CircleGeometry(.34,24),flat(0xcaf5ff));
  group.add(rim,spot);
  stroke(group,-.49,.08,-.13,.53,.052,0xffffff,.02);
  stroke(group,-.36,.06,-.16,.29,.026,0xffffff,.02);
  return {group,rim,spot};
}

function arm(hand:Object3D,side:number){
  const lower=hand.parent!,upper=lower.parent!;
  const q=new Quaternion(),e=new Quaternion(),unit=new Vector3();
  const up=lower.position.clone().normalize(),low=hand.position.clone().normalize();
  // Local rotations from the current authored pose; the rig resets them every frame.
  return (weight:number,angle:number,out:number,reach:number)=>{
    q.setFromUnitVectors(up,unit.set(side*out,-.59+angle,.56).normalize());
    e.setFromUnitVectors(low,unit.set(side*reach,.33+angle,.54).normalize().applyQuaternion(q.clone().invert()));
    upper.quaternion.slerp(q,weight);
    lower.quaternion.slerp(e,weight);
  };
}

export function makePetGags(stage:Group,handL:Object3D,handR:Object3D,head:Object3D){
  const root=new Group();root.name="MiBo visual gags";stage.add(root);
  let card:ReturnType<typeof paper>|undefined,hammer:Group|undefined;
  let pane:ReturnType<typeof reflections>|undefined;
  let marks:ReturnType<typeof pressMarks>[]|undefined;
  const hands=[handR,handL];
  const arms=hands.map((hand,i)=>arm(hand,i?1:-1));
  const palm=(hand:Object3D)=>stage.worldToLocal(hand.localToWorld(new Vector3(0,-.12,.045)));
  const model=(()=>{let o=head;while(o.parent&&o.parent!==stage)o=o.parent;return o;})();
  const scale=model.scale.clone(),origin=model.position.clone();
  let pressed=false;
  const impact=()=>hammer?.localToWorld(new Vector3(1.04,1.84,0));
  const animate=(rip:number,hit:number,glass:number)=>{
    if(pressed){
      model.scale.copy(scale);model.position.copy(origin);model.updateMatrixWorld(true);pressed=false;
    }
    root.visible=!!(rip||hit||glass);
    for(const item of root.children)item.visible=false;
    if(!root.visible)return;
    if(rip){
      if(!card){card=paper();root.add(card.group);}
      card.group.visible=true;
      const split=ramp(rip,.365,.50),fall=ramp(rip,.57,.905);
      const grab=pulse(rip,.015,.18,.57,.8);
      arms.forEach((pose,i)=>pose(grab,.04+.105*split*(i?1:-1),.14+.22*split,-.37+.69*split));
      const center=palm(handL).lerp(palm(handR),.5);
      card.halves.forEach((piece,i)=>{
        const sign=i?1:-1;
        const grip=palm(hands[i]!);
        piece.position.copy(center).lerp(grip,split);
        piece.position.x+=sign*(.78*fall-.55*split);
        piece.position.y-=fall*(2.3+i*.34);
        piece.position.z+=.21;
        piece.rotation.z=sign*(.28*split+1.2*fall);
        piece.scale.setScalar(ramp(rip,.045,.17)*(1-ramp(rip,.73,.91)));
      });
      const burst=ramp(rip,.38,.8);
      card.confetti.forEach((mesh,i)=>{
        mesh.position.set(Math.cos(i*2.4)*burst*1.8,5+Math.sin(i*2.4)*burst*1.3-burst*burst*2,2);
        mesh.rotation.z=i+burst*6;
        mesh.scale.setScalar(pulse(rip,.37,.425,.58,.81));
      });
    }else if(hit){
      if(!hammer){hammer=mallet();hammer.name="MiBo mallet";root.add(hammer);}
      const contact=screenPetContact.fracture;
      const lift=ramp(hit,.055,.36),strike=ramp(hit,.415,contact),rebound=ramp(hit,contact,.66);
      const windup=lift*(1-strike);
      arms[1]!(pulse(hit,.015,.15,.68,.92),1.16*lift-1.75*strike+.44*rebound,.60-.22*windup,.47-.48*windup);
      hammer.visible=true;
      hammer.position.copy(palm(handL));
      // Bigger head as the mallet cocks overhead, then stretch forward in the strike.
      // Keep the existing model and square transparent camera, without clipping the tip.
      const turn=-.52+.83*lift-2.10*strike+.65*rebound;
      hammer.rotation.z=turn;
      const c=Math.cos(turn),z=Math.sin(turn);
      const top=Math.max(-.65*c+Math.abs(z)*.18,1.84*c+Math.abs(c)*.60+Math.abs(z)*1.05);
      const width=Math.max(.65*Math.abs(z)+.18*Math.abs(c),Math.abs(1.84*z)+.60*Math.abs(z)+1.05*Math.abs(c));
      const available=Math.min((12.36-hammer.position.y)/Math.max(.1,top),
        (6.15-Math.abs(hammer.position.x))/width);
      const swelling=1+.60*pulse(hit,.15,.385,.46,.66);
      hammer.scale.setScalar(Math.min(swelling,Math.max(.1,available))*pulse(hit,.025,.14,.73,.94));
    }else{
      if(!pane){pane=reflections();root.add(pane.group);}
      const reflection=pulse(glass,.195,.27,.53,.69);
      pane.group.visible=reflection>0;
      pane.group.position.set(-3.35+5.64*ramp(glass,.195,.69),8.2,4.5);
      for(const glint of pane.glints)glint.material.opacity=.275*reflection;
      if(!marks){marks=[pressMarks(),pressMarks()];for(const mark of marks)root.add(mark.group);}
      const peak=pulse(glass,.04,.22,.71,.945),climb=pulse(glass,.33,.56,.65,.875);
      model.scale.copy(scale).multiplyScalar(1+.14*peak);
      model.position.set(origin.x+.14*climb,origin.y+.21*climb,origin.z+.24*peak);
      pressed=true;
      marks.forEach(({group,rim,spot},i)=>{
        const start=i?.17:.28,pressure=pulse(glass,start,start+.055,.695+i*.06,.79+i*.06);
        arms[i]!(pulse(glass,start-.155,start,.71+i*.045,.96),.38+.28*climb*(i?1:-.34),.28,.13);
        group.position.copy(palm(hands[i]!));group.position.z+=.36;
        group.visible=pressure>0;
        group.children.forEach(item=>{if(item instanceof Mesh&&item!==rim&&item!==spot)item.material.opacity=pressure;});
        const tap=pulse(glass,start,start+.05,start+.065,start+.13);
        group.scale.setScalar(.9+.54*tap+.11*climb);
        rim.material.opacity=(.42+.55*tap)*pressure;spot.material.opacity=.16*pressure;
      });
    }
    stage.updateMatrixWorld(true);
  };
  return {animate,impact};
}
