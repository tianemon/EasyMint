import {blinkAt} from "./frame-loop";
import {
  Texture, Bone, Box3, Color, MeshBasicMaterial, Shape, ShapeGeometry, DoubleSide, Group, Mesh, MeshStandardMaterial, Object3D, SkinnedMesh, SphereGeometry,
  TorusGeometry, type Camera, Quaternion, Vector3,
} from "three";
import {GLTFLoader} from "three/addons/loaders/GLTFLoader.js";
import {RoundedBoxGeometry} from "three/addons/geometries/RoundedBoxGeometry.js";
import type {PetPart} from "@shared/mibo-pet";
import {makeRoses} from "./roses";
import {makePetGags} from "./pet-gags";
import {throwPose,type Pose} from "./score";
import {graspAt,gripSamples,releaseAt} from "@shared/mibo-file-throw";

// The exported MiBo rig is Y-up, +Z forward, with rest-aligned local rotation axes.
export async function loadPetRig(bytes:ArrayBuffer){
  // Read the embedded atlas directly. The desktop window forbids blob URLs.
  const loader=new GLTFLoader();
  loader.register(parser=>({
    name:"MiBoEmbeddedAtlas",
    loadTexture(index){
      const source=parser.json.images?.[parser.json.textures[index].source];
      if(source?.mimeType!=="image/png"||source.bufferView===undefined)return null;
      return parser.getDependency("bufferView",source.bufferView).then(async (data:ArrayBuffer)=>{
        const texture=new Texture();
        // Geometry-only consumers in Node have no browser image decoder.
        if(typeof document==="undefined")return texture;
        texture.image=await createImageBitmap(new Blob([data],{type:"image/png"}),{colorSpaceConversion:"none"});
        texture.flipY=false;
        texture.needsUpdate=true;
        return texture;
      });
    },
  }));
  const {scene}=await loader.parseAsync(bytes,"");
  const bones=new Map<string,Bone>();
  const faces:SkinnedMesh[]=[];
  let skin:SkinnedMesh|undefined;
  scene.traverse(obj=>{
    if(obj instanceof Bone)bones.set(obj.name.replaceAll(".",""),obj);
    if(obj instanceof SkinnedMesh){
      if(obj.morphTargetDictionary)faces.push(obj);
      if(obj.morphTargetDictionary?.blink===undefined)skin=obj;
    }
  });
  function bone(name:string){
    const joint=bones.get(name);
    if(!joint)throw new Error("Missing MiBo joint: "+name);
    return joint;
  }
  const head=bone("Head"), chest=bone("Chest"), pelvis=bone("Pelvis"), restY=pelvis.position.y;
  const upper=bone("UpperArmL"), forearm=bone("ForearmL"), hand=bone("HandL");
  const upperR=bone("UpperArmR"), forearmR=bone("ForearmR");
  const left=bone("ThighL"),right=bone("ThighR"),shinL=bone("ShinL"),shinR=bone("ShinR");
  const handR=bone("HandR"),wrists=[hand,handR];
  const chair=makeChair(),stage=new Group();
  const flame=makeFlame();
  stage.add(chair,scene,flame);
  const flowers=makeRoses(stage,hand,handR);
  const gags=makePetGags(stage,hand,handR,head);
  function morph(key:string,value:number){
    for(const face of faces){
      const id=face.morphTargetDictionary?.[key];
      if(id!==undefined&&face.morphTargetInfluences)face.morphTargetInfluences[id]=value;
    }
  }
  // The two forearms travel at different heights, in front of the torso.
  // Work in the chest frame; never scale limbs or move their bind positions.
  function reach(arm:Bone,elbow:Bone,wrist:Bone,upperDirection:Vector3,lowerDirection:Vector3) {
    const toward=(from:Vector3,to:Vector3)=>new Quaternion().setFromUnitVectors(from.clone().normalize(),to.normalize());
    const upperQ=toward(elbow.position,upperDirection);
    const lowerQ=toward(wrist.position,lowerDirection.applyQuaternion(upperQ.clone().invert()));
    return (factor:number)=>{
      arm.quaternion.slerp(upperQ,factor);
      elbow.quaternion.slerp(lowerQ,factor);
    };
  }
  const crossed=(arm:Bone,elbow:Bone,wrist:Bone,side:number)=>reach(arm,elbow,wrist,
    new Vector3(-side*.08,-.52,.7),new Vector3(-side,.17+side*.24,.14));
  const gift=(arm:Bone,elbow:Bone,wrist:Bone,side:number)=>reach(arm,elbow,wrist,
    new Vector3(.095*side,-.78,.68),new Vector3(-.63*side,-.69,.74));
  const giftL=gift(upper,forearm,hand,1),giftR=gift(upperR,forearmR,handR,-1);
  const foldL=crossed(upper,forearm,hand,1),foldR=crossed(upperR,forearmR,handR,-1);
  const fingers=Array.from(bones).filter(([key])=>/^(Index|Middle|Ring|Pinky)0[12][LR]$/.test(key));
  const cheeks=makeBlush(skin),scowl=makeScowl(faces);
  let breathTime=0,previousTime=0;
  function animate(p:Pose,time:number){
    // Resume from the held pose without jumping through seconds of idle motion.
    breathTime+=Math.min(50,Math.max(0,time-previousTime));
    previousTime=time;
    const breathing=time===0?0:Math.sin(breathTime*.0021);
    stage.rotation.y=.11+.48*p.seat;
    scene.position.y=0;
    // Keep the planted foot still: the twist and weight shift start above the hips.
    chest.rotation.y=1.07*p.turn;
    chest.rotation.z=.11*p.lift-.04*p.stamp;
    chest.rotation.x=.35*p.bow+.075*p.hand+.009*breathing+.145*p.lean+.105*p.stamp-.065*p.fold;
    head.scale.setScalar(1+.148*p.inflate);
    head.rotation.set(.255*p.nod+.1*p.bow+.18*p.shy-.24*p.lookUp+.08*p.anger+.085*p.stamp,
      .61*p.look-.12*(p.hand-p.handR),.29*p.tilt+.14*(p.wave-p.waveR)-.025*breathing);
    const shy=p.shy*(1-Math.max(p.wave,p.hand));
    upper.rotation.set(-.95*p.hand-.19*shy-.28*p.seat,0,1.19*p.wave+.22*p.hand+.12*p.seat);
    forearm.rotation.set(-.80*p.seat-.46*p.hand-1.34*shy,0,1.05*p.wave+.19*p.sway-.52*shy);
    upperR.rotation.set(-.95*p.handR-.28*p.seat,0,-1.19*p.waveR-.22*p.handR-.12*p.seat);
    forearmR.rotation.set(-.80*p.seat-.46*p.handR,0,-1.05*p.waveR-.19*p.swayR);
    if(p.grip){giftL(p.grip);giftR(p.grip);}
    if(p.fold){foldL(p.fold);foldR(p.fold*p.fold);}
    for(const [key,joint] of fingers){
      const side=key.endsWith("L")?1:-1;
      const curl=Math.max(p.grip*.53,side===1?p.rose:0);
      joint.rotation.z=-side*curl*(key.includes("01")?.79:1.12);
    }
    handR.rotation.z=-.24*p.swayR;
    hand.rotation.z=.24*p.sway;
    pelvis.position.y=restY-(-shinL.position.y*(1-Math.cos(1.37*p.seat))+shinL.position.z*Math.sin(1.37*p.seat));
    left.rotation.x=right.rotation.x=-1.37*p.seat;
    shinL.rotation.x=shinR.rotation.x=1.37*p.seat;
    left.rotation.x-=.56*p.lift;
    shinL.rotation.x+=1.02*p.lift;
    bone("FootL").rotation.x=-.46*p.lift;
    chair.visible=p.chair>.001;
    chair.scale.setScalar(Math.max(.001,p.chair));
    chair.position.set(-2.75*(1-p.chair),0,-.92-1.28*(1-p.seat));
    const autoBlink=blinkAt(time);
    const blink=Math.max(p.blink,p.winkL||p.winkR?0:autoBlink*autoBlink*(3-2*autoBlink));
    const eyes=1-Math.max(blink,p.winkL,p.winkR);
    morph("sit",p.seat);
    morph("blink",blink);morph("winkL",p.winkL);morph("winkR",p.winkR);
    morph("happy",eyes*Math.min(1,p.smile));
    morph("sad",eyes*p.sad);morph("surprised",eyes*p.surprise);
    morph("lookRight",eyes*(1-p.smile)*.58*p.look);
    morph("lookUp",eyes*(1-p.smile)*.67*p.lookUp);
    morph("browL",.54*p.tilt+.28*p.surprise);
    morph("browR",.28*p.surprise);
    scowl(p.anger,blink);
    morph("open",.74*eyes*p.surprise);
    cheeks(p.blush);
    flame.visible=p.flare>.001;
    flame.scale.setScalar(p.flare);
    flame.rotation.z=.15+.13*p.inflate-.21*p.stamp;
    flame.position.set(-1.64-.12*p.inflate,8.82+.29*p.inflate,1.62);
    stage.updateMatrixWorld(true);
    gags.animate(p.rip,p.hammer,p.glass);
    flowers(p.rose,p.bouquet,p.lean);
  }
  const v=new Vector3();
  // Resolve the body part after testing rendered alpha. Projection follows moving joints.
  function hit(x:number,y:number,camera:Camera):PetPart{
    for(const wrist of wrists){
      wrist.getWorldPosition(v).project(camera);
      if(Math.hypot(x-v.x,y-v.y)<.145)return "hand";
    }
    head.getWorldPosition(v).project(camera);
    if(y>v.y-.035)return "head";
    if(chair.visible&&Math.abs(x)>.24&&y<-.3)return "chair";
    return "body";
  }
  // Sample the moving left palm in viewport space. Restore the neutral pose before first paint.
  function throwAnchors(camera:Camera){
    camera.updateMatrixWorld(true);
    const points=Array.from({length:gripSamples},(_,i)=>{
      animate(throwPose(graspAt+(releaseAt-graspAt)*i/(gripSamples-1)),0);
      hand.localToWorld(v.set(0,-.18,.06)).project(camera);
      return {x:(v.x+1)/2,y:(1-v.y)/2};
    });
    animate(throwPose(0),0);
    return points;
  }
  function headTop(camera:Camera){
    const crown=new Box3().setFromObject(scene,true).max.y;
    head.getWorldPosition(v);
    return v.set(v.x,crown,v.z).project(camera).clone();
  }
  return {stage,animate,hit,bones,faces,skin,chair,throwAnchors,headTop,hammerImpact:gags.impact};
}

// Reuse the existing brow masks and the downturned mouth from "sad".
// A downward slope at the inner brow reads differently from sadness.
function makeScowl(faces:SkinnedMesh[]){
  const face=faces.find(f=>f.morphTargetDictionary?.browL!==undefined);
  const pos=face?.geometry.getAttribute("position"),dict=face?.morphTargetDictionary;
  const masks=face?.geometry.morphAttributes.position;
  if(!pos||!dict||!masks||!face?.geometry.morphTargetsRelative)return ()=>{};
  const left=masks[dict.browL!],right=masks[dict.browR!],sad=masks[dict.sad!];
  if(!left||!right||!sad)return ()=>{};
  const points:{i:number;y:number;z:number;dy:number;dz:number;lid?:boolean}[]=[];
  for(let i=0;i<pos.count;i++){
    const x=Math.abs(pos.getX(i)-.055),y=pos.getY(i),z=pos.getZ(i);
    if(left.getY(i)||right.getY(i)){
      const dy=-.115+.42*(x-.68);
      points.push({i,y,z,dy,dz:-dy*.24});
    }else if(y>6.44&&y<7.27&&x>.18){
      // Squint toward the nose; leave lower lids anchored, including during a blink.
      const upper=Math.max(0,Math.min(1,(y-6.62)/.52));
      points.push({i,y,z,dy:upper*Math.min(0,(x-.91)*.53),dz:.012*upper,lid:true});
    }else if(y<6.43&&x<.32&&sad.getY(i)){
      points.push({i,y,z,dy:sad.getY(i)*.76,dz:sad.getZ(i)*.76});
    }
  }
  let previous=0,previousEyes=0;
  return (amount:number,blink:number)=>{
    const eyes=amount*(1-blink);
    if((amount===previous&&eyes===previousEyes)||!points.length)return;
    previous=amount;previousEyes=eyes;
    for(const {i,y,z,dy,dz,lid} of points){
      const w=lid?eyes:amount;
      pos.setY(i,y+dy*w);pos.setZ(i,z+dz*w);
    }
    pos.needsUpdate=true;
  };
}

// Tint only skin vertices beneath the eyes on the common MiBo bind mesh.
// The color travels with the skin, including during head turns and scaling.
function makeBlush(skin:SkinnedMesh|undefined){
  const color=skin?.geometry.getAttribute("color"),pos=skin?.geometry.getAttribute("position");
  if(!color||!pos)return ()=>{};
  const points:{i:number;red:number;green:number;blue:number;weight:number}[]=[];
  for(let i=0;i<pos.count;i++){
    const x=Math.abs(pos.getX(i)-.055),y=pos.getY(i),z=pos.getZ(i);
    if(z<.45||z>1.03||x<.22||x>1.12||y<6.15||y>6.8)continue;
    const weight=Math.exp(-(((x-.68)/.28)**2+((y-6.48)/.145)**2));
    if(weight>.025&&color.getX(i)>.54)points.push({i,red:color.getX(i),green:color.getY(i),blue:color.getZ(i),weight});
  }
  let previous=0;
  return (amount:number)=>{
    if(amount===previous||!points.length)return;
    previous=amount;
    for(const {i,red,green,blue,weight} of points){
      const w=amount*weight;
      color.setXYZ(i,red+(1-red)*w,green*(1-.73*w),blue*(1-.4*w));
    }
    color.needsUpdate=true;
  };
}

// A brief, two-tone cartoon flare marks the stomp, not the held sulk.
function makeFlame(){
  const flame=new Group();
  const outline=new Shape();
  outline.moveTo(0,0);
  outline.bezierCurveTo(-.54,.03,-.63,.52,-.4,.85);
  outline.quadraticCurveTo(-.38,.57,-.21,.56);
  outline.bezierCurveTo(-.34,.91,.18,1.14,.02,1.58);
  outline.bezierCurveTo(.54,1.16,.2,.93,.42,.71);
  outline.quadraticCurveTo(.53,.8,.51,1.01);
  outline.bezierCurveTo(.85,.39,.5,0,0,0);
  const geometry=new ShapeGeometry(outline,10);
  for(const inner of [false,true]){
    const mesh=new Mesh(geometry,new MeshBasicMaterial({color:inner?0xffcf57:0xf45028,side:DoubleSide}));
    if(inner){mesh.position.set(.015,.02,.015);mesh.scale.set(.55,.56,1);}
    flame.add(mesh);
  }
  return flame;
}

function makeChair(){
  const chair=new Group();
  const wood=new MeshStandardMaterial({color:new Color("#825032"),roughness:.54});
  const velvet=new MeshStandardMaterial({color:new Color("#8070bf"),roughness:.86});
  const trim=new MeshStandardMaterial({color:new Color("#efbe71"),metalness:.3,roughness:.52});
  function box(w:number,h:number,d:number,r:number,x:number,y:number,z:number,material:MeshStandardMaterial){
    const part=new Mesh(new RoundedBoxGeometry(w,h,d,3,r),material);
    part.position.set(x,y,z);chair.add(part);
    return part;
  }
  box(4.36,.23,3.29,.10,0,1.48,0,wood);
  box(4.48,.36,3.45,.17,0,1.76,0,velvet);
  box(4.22,3.64,.51,.24,0,3.49,-1.46,velvet);
  for(const side of [-1,1]){
    for(const back of [-1,1]){
      box(.26,1.51,.27,.08,side*1.83,.77,back*1.36,wood);
      box(.28,.19,.28,.06,side*1.83,.11,back*1.36,trim);
    }
    box(.32,1.04,2.75,.15,side*2.02,2.19,0,velvet);
    const knob=new Mesh(new SphereGeometry(.13,12,10),trim);
    knob.position.set(side*2,2.54,1.34);chair.add(knob);
  }
  const rim=new Mesh(new TorusGeometry(1.96,.044,6,40),trim);
  rim.rotation.x=Math.PI/2;rim.position.y=1.65;rim.scale.y=.76;chair.add(rim);
  return chair;
}

export function disposeObject(root:Object3D){
  const disposed=new Set<object>();
  root.traverse(o=>{
    if(o instanceof SkinnedMesh&&!disposed.has(o.skeleton)){o.skeleton.dispose();disposed.add(o.skeleton);}
    if(!(o instanceof Mesh))return;
    if(!disposed.has(o.geometry)){o.geometry.dispose();disposed.add(o.geometry);}
    for(const material of Array.isArray(o.material)?o.material:[o.material]){
      if(material instanceof MeshStandardMaterial&&material.map&&!disposed.has(material.map)){
        material.map.dispose();
        if(typeof ImageBitmap!=="undefined"&&material.map.image instanceof ImageBitmap)material.map.image.close();
        disposed.add(material.map);
      }
      if(!disposed.has(material)){material.dispose();disposed.add(material);}
    }
  });
}
