import {blinkAt} from "./idle";
import {ramp} from "./motion";
import {secondaryMotion} from "./secondary";
import {
  Texture, Bone, Box3, MeshBasicMaterial, MeshMatcapMaterial, Shape, ShapeGeometry, DoubleSide, Group, Mesh, MeshStandardMaterial, Object3D, SkinnedMesh,
  type Camera, Quaternion, Vector3,
} from "three";
import {GLTFLoader} from "three/addons/loaders/GLTFLoader.js";
import {armchair} from "./armchair";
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
  const neck=bone("Neck"),head=bone("Head"), chest=bone("Chest"), pelvis=bone("Pelvis"), restY=pelvis.position.y;
  const upper=bone("UpperArmL"), forearm=bone("ForearmL"), hand=bone("HandL");
  const upperR=bone("UpperArmR"), forearmR=bone("ForearmR");
  const left=bone("ThighL"),right=bone("ThighR"),shinL=bone("ShinL"),shinR=bone("ShinR");
  const handR=bone("HandR"),wrists=[hand,handR];
  const chair=new Group(),stage=new Group();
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
  const gripAxis=new Vector3(-.299,-.168,.212).normalize();
  const thumbs=[bone("Thumb01L"),bone("Thumb01R")];
  const fingers=Array.from(bones).filter(([key])=>/^(Index|Middle|Ring|Pinky)0[12][LR]$/.test(key));
  const cheeks=makeBlush(skin),scowl=makeScowl(faces);
  const secondary=secondaryMotion(bones);
  const restChestY=chest.position.y;
  const shoulder=bone("ShoulderL"),shoulderR=bone("ShoulderR");
  function animate(p:Pose,time:number){
    const breathing=p.breath;
    chest.position.y=restChestY+.045*breathing;
    secondary(p);
    shoulder.rotation.z=.089*p.wave+.041*p.hand+.029*breathing;
    shoulderR.rotation.z=-.089*p.waveR-.041*p.handR-.029*breathing;
    stage.rotation.y=.11+.48*p.seat;
    scene.position.y=0;
    // Keep the planted foot still: the twist and weight shift start above the hips.
    chest.rotation.y=1.07*p.turn-.104*p.weight;
    chest.rotation.z=.11*p.lift-.04*p.stamp+p.roll+.061*p.weight;
    const overhead=Math.max(p.wave,p.waveR);
    chest.rotation.x=-.175*overhead+.35*p.bow+.075*p.hand+.009*breathing+.145*p.lean+.105*p.stamp-.065*p.fold;
    head.scale.setScalar(1+.148*p.inflate);
    neck.rotation.x=.111*overhead;
    head.rotation.set(.036*overhead+.255*p.nod+.1*p.bow+.18*p.shy-.039*breathing-.24*p.lookUp+.08*p.anger+.085*p.stamp,
      .61*p.look-.12*(p.hand-p.handR)-.8*p.turn*p.gripHammer-.64*p.turn*p.fold,.29*p.tilt+.14*(p.wave-p.waveR)-.025*breathing-.045*p.weight);
    const shy=p.shy*(1-Math.max(p.wave,p.hand));
    // Lift from the shoulder out and forward, then turn the open hand.
    // A straight vertical elbow would pass through the wide hair silhouette.
    upper.rotation.set(-.95*p.hand-.19*shy-.28*p.seat-1.07*p.wave,0,
      1.047*p.wave+.22*p.hand+.12*p.seat,"ZXY");
    forearm.rotation.set(-.8*p.seat-.46*p.hand-1.34*shy-.34*p.wave,
      -.142*p.wave,-.069*p.wave+.174*p.sway-.52*shy);
    upperR.rotation.set(-.95*p.handR-.28*p.seat-1.07*p.waveR,0,
      -1.047*p.waveR-.22*p.handR-.12*p.seat,"ZXY");
    forearmR.rotation.set(-.8*p.seat-.46*p.handR-.34*p.waveR,.142*p.waveR,
      .069*p.waveR-.174*p.swayR);
    if(p.grip){giftL(p.grip);giftR(p.grip);}
    if(p.fold){foldL(p.fold);foldR(p.fold*p.fold);}
    hand.rotation.set(.31*p.hand*p.reach+.32*p.wave,.97*p.hand*p.reach+1.12*p.wave,
      .46*p.sway+1.34*p.wave,"ZXY");
    handR.rotation.set(.31*p.handR*p.reach+.32*p.waveR,-.97*p.handR*p.reach-1.12*p.waveR,
      -.46*p.swayR-1.34*p.waveR,"ZXY");
    thumbs[0]!.rotation.set(-.18*p.wave+1.05*p.gripHammer,.63*Math.max(p.rose,.6*p.grip)-.72*p.gripHammer,-.14*p.wave-.825*p.gripHammer);
    thumbs[1]!.rotation.set(-.18*p.waveR,-.38*p.grip,.14*p.waveR);
    for(const [key,joint] of fingers){
      const side=key.endsWith("L")?1:-1;
      const curl=Math.max(p.grip*.53,side===1?Math.max(p.rose,p.gripHammer):0);
      const spread=key.startsWith("Index")?.14:key.startsWith("Pinky")?-.16:key.startsWith("Ring")?-.07:0;
      const open=p.glass?ramp(p.glass,.095,.22)*(1-ramp(p.glass,.74,.888)):side===1?p.wave+p.hand*p.reach:p.waveR+p.handR*p.reach;
      if(side===1&&p.gripHammer){
        joint.quaternion.setFromAxisAngle(gripAxis,-p.gripHammer*(key.includes("01")?.48:1.29));
      }else{
        joint.rotation.set(spread*open*(1-curl),0,-side*curl*(key.includes("01")?.79:1.12));
      }
    }

    pelvis.position.y=restY-(-shinL.position.y*(1-Math.cos(1.37*p.seat))+shinL.position.z*Math.sin(1.37*p.seat));
    left.rotation.x=right.rotation.x=-1.37*p.seat;
    shinL.rotation.x=shinR.rotation.x=1.37*p.seat;
    left.rotation.x-=.56*p.lift;
    shinL.rotation.x+=1.02*p.lift;
    bone("FootL").rotation.x=-.46*p.lift;
    if(p.brace){
      const shank=shinL.position,ankle=bone("FootL").position;
      const angle=p.brace;
      const dz=shank.z*(1-Math.cos(angle))+shank.y*Math.sin(angle);
      const len=Math.hypot(ankle.y,ankle.z);
      const lower=Math.asin(ankle.z/len)-Math.asin((ankle.z+dz)/len);
      pelvis.position.y+=shank.y*(1-Math.cos(angle))-shank.z*Math.sin(angle)
        +ankle.y*(1-Math.cos(lower))+ankle.z*Math.sin(lower);
      left.rotation.x=right.rotation.x=-angle;
      shinL.rotation.x=shinR.rotation.x=angle+lower;
      bone("FootL").rotation.x=bone("FootR").rotation.x=-lower;
    }else bone("FootR").rotation.x=0;
    chair.visible=p.chair>.001;
    if(chair.visible&&!chair.children.length)chair.add(armchair());
    const dock=ramp(p.chair,0,.82),stop=ramp(p.chair,.82,1);
    chair.scale.setScalar(Math.max(.001,ramp(p.chair,0,.45)));
    chair.position.set(-3.75*(1-dock)+.16*(dock-stop),.079*(dock-stop),-.92-1.28*(1-p.seat));
    chair.rotation.set(0,-.61*(1-dock)+.046*(dock-stop),.043*(dock-stop));
    const autoBlink=p.hammer||p.rip||p.glass?0:blinkAt(time);
    const blink=Math.max(p.blink,p.winkL||p.winkR?0:autoBlink);
    const eyes=1-Math.max(blink,p.winkL,p.winkR);
    morph("sit",p.seat);
    morph("blink",blink);morph("winkL",p.winkL);morph("winkR",p.winkR);
    morph("happy",eyes*Math.min(1,p.smile));
    morph("sad",eyes*p.sad);morph("surprised",eyes*p.surprise);
    morph("lookRight",eyes*(1-p.smile)*.58*Math.max(-1,Math.min(1,p.look+p.gazeX)));
    morph("lookUp",eyes*(1-p.smile)*.67*Math.max(-1,Math.min(1,p.lookUp+p.gazeY)));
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
    gags.animate(p.rip,p.hammer,p.glass,p.force);
    flowers(p.rose,p.bouquet,p.lean,p.follow);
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
  return {stage,animate,hit,bones,faces,skin,chair,throwAnchors,headTop,hammerImpact:gags.impact,screenContact:gags.contact};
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
  const joints=skin?.geometry.getAttribute("skinIndex");
  if(!color||!pos||!joints)return ()=>{};
  const points:{i:number;red:number;green:number;blue:number;weight:number}[]=[];
  for(let i=0;i<pos.count;i++){
    const x=Math.abs(pos.getX(i)-.055),y=pos.getY(i),z=pos.getZ(i);
    if(z<.64||x<.29||x>1.08||y<6.12||y>6.72||joints.getX(i)!==4)continue;
    const weight=Math.exp(-(((x-.776)/.21)**2+((y-6.43)/.135)**2));
    if(weight>.025&&color.getX(i)>.54)points.push({i,red:color.getX(i),green:color.getY(i),blue:color.getZ(i),weight});
  }
  let previous=0;
  return (amount:number)=>{
    if(amount===previous||!points.length)return;
    previous=amount;
    for(const {i,red,green,blue,weight} of points){
      const w=amount*weight;
      color.setXYZ(i,red+(1-red)*w,green*(1-.32*w),blue*(1-.23*w));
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

export function disposeObject(root:Object3D){
  const disposed=new Set<object>();
  root.traverse(o=>{
    if(o instanceof SkinnedMesh&&!disposed.has(o.skeleton)){o.skeleton.dispose();disposed.add(o.skeleton);}
    if(!(o instanceof Mesh))return;
    if(!disposed.has(o.geometry)){o.geometry.dispose();disposed.add(o.geometry);}
    for(const material of Array.isArray(o.material)?o.material:[o.material]){
      if(material instanceof MeshMatcapMaterial&&material.matcap&&!disposed.has(material.matcap)){
        material.matcap.dispose();disposed.add(material.matcap);
      }
      if(material instanceof MeshStandardMaterial&&material.map&&!disposed.has(material.map)){
        material.map.dispose();
        if(typeof ImageBitmap!=="undefined"&&material.map.image instanceof ImageBitmap)material.map.image.close();
        disposed.add(material.map);
      }
      if(!disposed.has(material)){material.dispose();disposed.add(material);}
    }
  });
}
