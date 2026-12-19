import {expect,it} from "vitest";
import {petAvatars,sequence} from "@shared/mibo-pet";
import {PetActivity} from "./activity";
import {neutral,PetScore} from "./score";

it("an initial snapshot and a repeated notice do not replay the latest completed task",()=>{
  const a=new PetActivity("maid");
  const state={generation:"one",phase:"idle",notice:{outcome:"completed",sequence:3}} as const;
  a.update(state,100,true);
  expect(a.sample(450)).toEqual(neutral());
  expect(a.update(state,470)).toBe(false);
  const latest={...state,notice:{...state.notice,sequence:4}};
  expect(a.update(latest,500)).toBe(true);
  expect(a.sample(840).bow).toBeGreaterThan(.65);
  expect(a.update(latest,845)).toBe(false);
  expect(a.sample(1500).smile).toBeGreaterThan(.5);
  expect(a.sample(2200)).toEqual(neutral());
  expect(a.update(state,2300)).toBe(false);
  expect(a.active(2500)).toBe(false);
  expect(a.sample(5100)).toEqual(neutral());
});
it.each(petAvatars)("settles real %s state without replaying it; returns from an insert to the newest pose",avatar=>{
  const a=new PetActivity(avatar);
  const working={phase:"working",generation:"one"} as const;
  a.update(working,0);
  expect(a.sample(180).nod).toBeGreaterThan(.55);
  const held=a.sample(1700);
  expect(held.bow).toBeGreaterThan(0);
  expect(held.lookUp).toBeLessThan(0);
  expect(a.update(working,5000)).toBe(false);
  expect(a.sample(5500)).toEqual(held);
  a.perform(sequence("wave","wave","wave"),5600);
  a.update({...working,phase:"waiting"},5800);
  expect(a.sample(6100).wave).toBeGreaterThan(.9);
  expect(a.sample(9000)).toMatchObject({tilt:expect.any(Number),wave:0});
  expect(a.sample(9000).handR).toBeGreaterThan(0);
  expect(a.sample(12000)).toEqual(a.sample(9000));
  a.update({...working,phase:"reviewing"},12400);
  expect(a.sample(14200).look).toBeGreaterThan(0);
  a.update({...working,phase:"idle",notice:{outcome:"failed",sequence:5}},14500);
  expect(a.sample(15100).sad).toBeGreaterThan(.6);
  expect(a.sample(16100)).toEqual(neutral());
  a.perform(sequence("chair_in","sit"),16500);
  expect(a.sample(17850).seat).toBe(1);
  a.interrupt();
  expect(a.sample(17860)).toEqual(neutral());
});
it("samples a delayed, repeated simultaneous gesture, including a frozen midpoint and explicit eye side",()=>{
  const s=new PetScore({steps:[{
    action:"wave",side:"right",intensity:.65,durationMs:700,holdMs:125,delayMs:400,repeat:2,
    parallel:[{action:"glance",target:"down",intensity:.6},{action:"blink",side:"left"},{action:"smile",intensity:.72}],
  }]});
  expect(s.length).toBe(2050);
  expect(s.sample(399)).toEqual(neutral());
  expect(s.sample(750)).toEqual(s.sample(870));
  expect(s.sample(750)).toEqual(s.sample(1575));
  expect(s.sample(750)).toMatchObject({wave:0,waveR:.65,lookUp:-.6,winkL:1,winkR:0,smile:.72});
  expect(s.sample(2050)).toEqual(neutral());
  const arm=(easing:"ease_in"|"ease_out")=>new PetScore({steps:[{action:"offer_hand",durationMs:1000,side:"both",easing}]}).sample(250);
  expect(arm("ease_in").hand).toEqual(arm("ease_in").handR);
  expect(arm("ease_in").hand).toBeLessThan(arm("ease_out").hand);
});

it("acknowledges a chair tap while seated, then gets up before stowing the chair",()=>{
  const a=new PetActivity("maid");
  a.perform(sequence("chair_in","sit","wait","stand","chair_out"),0);
  a.perform(sequence("nod","wave"),1400,true);
  expect(a.sample(1720)).toMatchObject({seat:1,chair:1});
  expect(a.sample(2280).wave).toBeGreaterThan(.7);
  expect(a.sample(3235).seat).toBeLessThan(.9);
  expect(a.sample(3235).chair).toBe(1);
  expect(a.sample(3650).seat).toBe(0);
  expect(a.sample(4100)).toEqual(neutral());
});
