import {readFileSync} from "node:fs";
import {Vector3} from "three";
import {expect,it} from "vitest";
import {petAvatars,sequence} from "@shared/mibo-pet";
import {loadPetRig,disposeObject} from "./rig";
import {PetScore} from "./score";

it.each(petAvatars)("holds the stem in one palm and centres a bouquet between both hands (%s)",async name=>{
  const data=readFileSync("assets/mibo-pet/"+name+".glb");
  const rig=await loadPetRig(data.buffer.slice(data.byteOffset,data.byteOffset+data.byteLength) as ArrayBuffer);
  const palm=(side:string)=>rig.bones.get("Hand"+side)!.localToWorld(new Vector3(0,-.18,.06));
  for(const action of ["offer_rose","offer_bouquet"] as const){
    const score=new PetScore(sequence(action));
    expect(rig.stage.getObjectByName(action)).toBeUndefined();
    for(const t of [.27,.48,.6,.78]){
      rig.animate(score.sample(score.length*t),0);
      const mesh=rig.stage.getObjectByName(action)!;
      expect(mesh.visible).toBe(true);
      const grip=palm("L");
      if(action==="offer_bouquet"){
        expect(grip.distanceTo(palm("R"))).toBeLessThan(.85);
        grip.lerp(palm("R"),.5);
      }
      expect(mesh.getWorldPosition(new Vector3()).distanceTo(grip)).toBeLessThan(.0001);
      expect(rig.bones.get("Index01L")!.rotation.z).toBeLessThan(0);
    }
    rig.animate(score.sample(score.length),0);
    expect(rig.stage.getObjectByName(action)!.visible).toBe(false);
    expect(rig.bones.get("Index01L")!.rotation.z).toBeCloseTo(0);
  }
  disposeObject(rig.stage);
});
