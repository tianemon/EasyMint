import {readFileSync} from "node:fs";
import {OrthographicCamera,Vector3} from "three";
import {expect,it} from "vitest";
import {petActions,sequence} from "@shared/mibo-pet";
import {loadPetRig,disposeObject} from "./rig";
import {PetScore} from "./score";

it("retargets the actual packaged maid asset, maps projected joints and returns the chair to neutral",async()=>{
  const data=readFileSync("assets/mibo-pet/maid.glb");
  const rig=await loadPetRig(data.buffer.slice(data.byteOffset,data.byteOffset+data.byteLength) as ArrayBuffer);
  expect(rig.bones.size).toBe(112);
  const morphNames=rig.faces.flatMap(f=>Object.keys(f.morphTargetDictionary??{}));
  expect(morphNames).toEqual(expect.arrayContaining(["sit","blink","happy","lookRight"]));
  const score=new PetScore(sequence("chair_in","sit","wave","wait","stand","chair_out"));
  const point=(name:string)=>rig.bones.get(name)!.getWorldPosition(new Vector3());
  rig.animate(score.sample(0),0);
  const rest=point("HandL"),foot=point("FootL");
  const camera=new OrthographicCamera(-6.75,6.75,6.75,-6.75,.1,80);
  camera.position.set(0,6.1,25);camera.updateMatrixWorld(true);
  for(const [name,region] of [["Head","head"],["HandL","hand"],["HandR","hand"],["Pelvis","body"]] as const){
    const p=point(name).project(camera);
    expect(rig.hit(p.x,p.y,camera)).toBe(region);
  }
  for(let t=0;t<score.length;t+=35){
    rig.animate(score.sample(t),0);
    expect(point("FootL").y).toBeCloseTo(foot.y,2);
  }
  rig.animate(score.sample(1810),0);
  expect(rig.chair.visible).toBe(true);
  expect(point("HandL").y).toBeGreaterThan(rest.y+.65);
  expect(point("Pelvis").y).toBeCloseTo(2.48,1);
  const dress=rig.faces.find(f=>f.morphTargetDictionary?.sit!==undefined)!;
  expect(dress.morphTargetInfluences![dress.morphTargetDictionary!.sit!]).toBe(1);
  rig.animate(score.sample(score.length),0);
  expect(rig.chair.visible).toBe(false);
  expect(point("HandL").distanceTo(rest)).toBeLessThan(.0001);
  disposeObject(rig.stage);
});
it("bounds each verb and closes incomplete chair and glance sequences",()=>{
  for(const action of petActions){
    const score=new PetScore(sequence(action));
    expect(score.length).toBeGreaterThan(0);
    expect(Object.values(score.sample(score.length))).toEqual(expect.arrayContaining([0]));
    expect(Object.values(score.sample(score.length)).every(v=>v===0)).toBe(true);
  }
  const score=new PetScore(sequence("chair_in","sit","look_away"));
  expect(score.sample(score.length)).toMatchObject({chair:0,seat:0,look:0});
});

it("keeps the anonymous tile pinned to the moving GLB palm, then throws above the display",async()=>{
  const {flightPoint,graspAt,releaseAt,exitAt}=await import("@shared/mibo-file-throw");
  const {throwPose}=await import("./score");
  const data=readFileSync("assets/mibo-pet/maid.glb");
  const rig=await loadPetRig(data.buffer.slice(data.byteOffset,data.byteOffset+data.byteLength) as ArrayBuffer);
  const camera=new OrthographicCamera(-6.75,6.75,6.75,-6.75,.1,80);
  camera.position.set(0,6.1,25);
  const anchors=rig.throwAnchors(camera);
  expect(anchors).toHaveLength(11);
  expect(anchors.every(p=>p.x>0&&p.x<1&&p.y>0&&p.y<1)).toBe(true);
  const grip=anchors.map(p=>({x:810+p.x*288,y:420+p.y*288}));
  const f={start:0,origin:{x:100,y:160},grip,edge:{x:650,y:-35}};
  expect(flightPoint(f,0)).toMatchObject(f.origin);
  for(let ms=graspAt;ms<=releaseAt;ms+=10){
    rig.animate(throwPose(ms),0);
    const hand=rig.bones.get("HandL")!.localToWorld(new Vector3(0,-.18,.06)).project(camera);
    const tile=flightPoint(f,ms);
    expect(Math.hypot(tile.x-810-(hand.x+1)*144,tile.y-420-(1-hand.y)*144)).toBeLessThan(3);
  }
  expect(grip.at(-1)!.y).toBeLessThan(grip[0]!.y-10);
  expect(flightPoint(f,exitAt).y).toBeLessThan(0);
  expect(Object.values(throwPose(exitAt)).every(v=>v===0)).toBe(true);
  disposeObject(rig.stage);
});

it.each(["maid","energy","builder","teacher","catgirl","overtime"])("loads, poses, and samples the actual %s rig",async name=>{
  const glb=readFileSync("assets/mibo-pet/"+name+".glb");
  const rig=await loadPetRig(glb.buffer.slice(glb.byteOffset,glb.byteOffset+glb.byteLength) as ArrayBuffer);
  expect(rig.bones.size).toBe(112);
  const face=rig.faces.find(m=>m.morphTargetDictionary?.winkL!==undefined)!;
  expect(face.morphTargetInfluences).toHaveLength(11);
  expect(Object.keys(face.morphTargetDictionary!)).toContain("winkR");
  const sample=(key:string)=>face.morphTargetInfluences![face.morphTargetDictionary![key]!];
  const score=new PetScore({steps:[{
    action:"wave",side:"right",parallel:[{action:"blink",side:"left"},{action:"glance",target:"up"}],
  }]});
  rig.animate(score.sample(score.length/2),0);
  expect(rig.bones.get("UpperArmL")!.rotation.z).toBe(0);
  expect(rig.bones.get("UpperArmR")!.rotation.z).toBeLessThan(-1);
  expect(rig.bones.get("Head")!.rotation.x).toBeLessThan(-.2);
  expect(sample("winkL")).toBe(1);
  expect(sample("winkR")).toBe(0);
  const camera=new OrthographicCamera(-6.75,6.75,6.75,-6.75,.1,80);
  camera.position.set(0,6.1,25);
  const anchors=rig.throwAnchors(camera);
  expect(anchors).toHaveLength(11);
  expect(anchors.every(p=>p.x>0&&p.x<1&&p.y>0&&p.y<1)).toBe(true);
  const point=()=>rig.bones.get("FootL")!.getWorldPosition(new Vector3()).y;
  const before=point();
  const seat=new PetScore(sequence("chair_in","sit","wait","stand","chair_out"));
  for(let t=0;t<seat.length;t+=83){
    rig.animate(seat.sample(t),0);
    expect(point()).toBeCloseTo(before,4);
  }
  disposeObject(rig.stage);
});

it.each(["maid","energy","builder","teacher","catgirl","overtime"])("grounds and resets the emotional sequence on %s",async name=>{
  const data=readFileSync("assets/mibo-pet/"+name+".glb");
  const rig=await loadPetRig(data.buffer.slice(data.byteOffset,data.byteOffset+data.byteLength) as ArrayBuffer);
  const score=new PetScore(sequence("angry"));
  const point=(joint:string)=>rig.bones.get(joint)!.getWorldPosition(new Vector3());
  const pose=(at:number)=>rig.animate(score.sample(at*score.length),at*score.length);
  pose(0);
  const support=point("FootR"),foot=point("FootL");
  const face=rig.faces.find(m=>m.morphTargetDictionary?.blink!==undefined)!.geometry.getAttribute("position");
  const skin=rig.skin!.geometry.getAttribute("color");
  const baseline=face.array.slice(),baseColors=skin.array.slice();
  for(let i=0;i<=60;i++){
    pose(i/60);
    expect(point("FootR").distanceTo(support)).toBeLessThan(.0001);
    expect(point("FootL").y).toBeGreaterThanOrEqual(foot.y-.0001);
  }
  pose(.22);
  expect(point("FootL").y).toBeGreaterThan(foot.y+.22);
  expect(face.array.some((v,i)=>v!==baseline[i])).toBe(true);
  pose(.317);
  expect(point("FootL").distanceTo(foot)).toBeLessThan(.0001);
  expect(rig.bones.get("Head")!.scale.x).toBeGreaterThan(1.1);
  pose(.6);
  expect(rig.bones.get("Chest")!.rotation.y).toBeGreaterThan(1);
  const chest=rig.bones.get("Chest")!;
  expect(chest.worldToLocal(point("HandL")).x).toBeLessThan(0);
  expect(chest.worldToLocal(point("HandR")).x).toBeGreaterThan(0);
  pose(1);
  expect(rig.bones.get("Head")!.scale.x).toBe(1);
  expect(face.array.every((v,i)=>v===baseline[i])).toBe(true);
  const shy=new PetScore(sequence("shy"));
  rig.animate(shy.sample(shy.length*.49),0);
  expect(skin.array.some((v,i)=>v!==baseColors[i])).toBe(true);
  rig.animate(shy.sample(shy.length),0);
  expect(skin.array.every((v,i)=>v===baseColors[i])).toBe(true);
  disposeObject(rig.stage);
});
