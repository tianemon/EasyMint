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
