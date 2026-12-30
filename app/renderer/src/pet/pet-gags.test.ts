import {readFileSync} from "node:fs";
import {expect,it} from "vitest";
import {Box3,OrthographicCamera,Vector3} from "three";
import {petAvatars,sequence} from "@shared/mibo-pet";
import {gagPose} from "./pet-gag-score";
import {screenPetContact} from "@shared/mibo-screen-effect";
import {loadPetRig,disposeObject} from "./rig";
import {PetScore,neutral} from "./score";

it.each(petAvatars)("keeps visual gags bounded, seekable and interruptible on %s",async avatar=>{
  const glb=readFileSync("assets/mibo-pet/"+avatar+".glb");
  const rig=await loadPetRig(glb.buffer.slice(glb.byteOffset,glb.byteOffset+glb.byteLength) as ArrayBuffer);
  const root=rig.stage.getObjectByName("MiBo visual gags")!;
  const point=(name:string)=>rig.bones.get(name)!.getWorldPosition(new Vector3());
  const idle=new PetScore(sequence("wait")).sample(0);
  rig.animate(idle,0);
  const rest=point("Head");
  const camera=new OrthographicCamera(-6.75,6.75,6.75,-6.75,.1,80);
  camera.position.set(0,6.1,25);camera.updateMatrixWorld();
  const crown=rig.headTop(camera).y*6.75+6.1;
  const hammerAt=(t:number)=>{
    const pose=neutral();gagPose(pose,"hammer_crack",t,1);pose.hammer=t;
    rig.animate(pose,0);
    return root.getObjectByName("MiBo mallet")!;
  };
  const held=hammerAt(.385);
  expect(held.scale.x).toBeGreaterThan(1.45);
  const upperCap=rig.hammerImpact()!;
  expect(upperCap.y).toBeGreaterThan(crown+.2);
  const impact=screenPetContact.fracture;
  hammerAt(impact);
  expect(upperCap.y-rig.hammerImpact()!.y).toBeGreaterThan(6);
  rig.animate(idle,0);
  for(const name of ["rip_icon","hammer_crack","glass_climb"] as const){
    const score=new PetScore(sequence(name));
    const at=(t:number)=>rig.animate(score.sample(t*score.length),0);
    at(.31);
    expect(root.visible).toBe(true);
    const grip=point("HandL");
    at(.63);
    if(name==="glass_climb")expect(point("Head").y).toBeGreaterThan(rest.y+.7);
    at(.31);
    expect(point("HandL").distanceTo(grip)).toBeLessThan(.0001);
    if(name==="rip_icon"){
      const before=point("HandL").distanceTo(point("HandR"));
      at(.5);
      expect(point("HandL").distanceTo(point("HandR"))).toBeGreaterThan(before+1);
    }
    for(const t of [.20,.30,.409,.46,.55,.68]){
      at(t);
      for(const prop of root.children.filter(p=>p.visible)){
        const box=new Box3().setFromObject(prop);
        expect(box.max.x).toBeLessThan(6.75);
        expect(box.min.x).toBeGreaterThan(-6.75);
        expect(box.max.y).toBeLessThan(12.85);
        expect(box.min.y).toBeGreaterThan(-.65);
      }
    }
    rig.animate(idle,0);
    expect(root.visible).toBe(false);
    expect(point("Head").distanceTo(rest)).toBeLessThan(.0001);
  }
  disposeObject(rig.stage);
});

it("drives the forged face from behind the shoulder to the pane with a planted stance and a stable grip",async()=>{
  const bytes=readFileSync("assets/mibo-pet/overtime.glb");
  const rig=await loadPetRig(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength) as ArrayBuffer);
  const score=new PetScore(sequence("hammer_crack"));
  const at=(t:number)=>{rig.animate(score.sample(t*score.length),0);return rig.hammerImpact();};
  at(0);
  const foot=rig.bones.get("FootR")!,support=foot.getWorldPosition(new Vector3());
  const back=at(.22)!;
  expect(back.z).toBeLessThan(-2);
  expect(at(.385)!.y).toBeGreaterThan(10);
  const hit=at(screenPetContact.fracture)!;
  const prop=rig.stage.getObjectByName("MiBo mallet")!;
  expect(new Vector3(1,0,0).transformDirection(prop.matrixWorld).z).toBeCloseTo(1,6);
  expect(hit.z).toBeGreaterThan(3.3);
  expect(at(.487)!.z).toBeLessThan(hit.z-1);
  expect(at(.59)!.z).toBeLessThan(hit.z-.5);
  const box=new Box3(),q=rig.bones.get("HandL")!.quaternion.clone();
  const palm=new Vector3(),wr=rig.bones.get("HandL")!;
  at(.18);
  const target=wr.worldToLocal(prop.getWorldPosition(new Vector3()));
  at(0);q.copy(wr.quaternion);
  for(let i=1;i<=250;i++){
    const t=i/250;
    const tip=at(t);
    expect(wr.quaternion.angleTo(q)).toBeLessThan(.5);
    q.copy(wr.quaternion);
    expect(foot.getWorldPosition(new Vector3()).distanceTo(support)).toBeLessThan(.00001);
    if(!tip)continue;
    expect(tip.z).toBeLessThan(hit.z+.025);
    if(i%5===0){
      box.setFromObject(prop,true);
      expect(box.max.x).toBeLessThan(6.75);
      expect(box.min.y).toBeGreaterThan(-.65);
      expect(box.max.y).toBeLessThan(12.85);
    }
    if(t>.16&&t<.824){
      wr.worldToLocal(prop.getWorldPosition(palm));
      expect(palm.distanceTo(target)).toBeLessThan(.00001);
    }
  }
  expect(rig.hammerImpact()).toBeUndefined();
  disposeObject(rig.stage);
});

it("projects both contacts in order and the tearing seam in the same camera as the preview",async()=>{
  const {projectContacts}=await import("./screen-effect-score");
  const buffer=readFileSync("assets/mibo-pet/maid.glb");
  const rig=await loadPetRig(buffer.buffer.slice(buffer.byteOffset,buffer.byteOffset+buffer.byteLength) as ArrayBuffer);
  const camera=new OrthographicCamera(-6.75,6.75,6.75,-6.75,.1,80);
  camera.position.set(0,6.1,25);camera.updateMatrixWorld();
  const beats=projectContacts(sequence("glass_climb","rip_icon","hammer_crack"),(pose,kind,second)=>{
    rig.animate(pose,0);
    return rig.screenContact(kind,second)?.project(camera);
  });
  expect(beats.map(b=>b.kind)).toEqual(["tap","tap","tear","fracture"]);
  expect(beats[0]!.origin.x).toBeGreaterThan(beats[1]!.origin.x+.1);
  expect(beats[1]!.at-beats[0]!.at).toBeCloseTo(.11*2700);
  expect(beats[2]!.origin.x).toBeCloseTo(.5,1);
  expect(beats[3]!.origin.x).toBeGreaterThan(.69);
  disposeObject(rig.stage);
});
