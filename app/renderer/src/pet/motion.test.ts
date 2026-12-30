import {expect,it} from "vitest";
import {petAvatars,sequence, type PetStep} from "@shared/mibo-pet";
import {PetAttention} from "./attention";
import {blinkAt,idleAccent,idleDelay} from "./idle";
import {PetScore,neutral,throwPose} from "./score";
import {PetActivity} from "./activity";
import {exitAt} from "@shared/mibo-file-throw";

it("leads with the eyes, then turns the head and recovers naturally",()=>{
  const g=new PetScore({steps:[{action:"glance",target:"left",durationMs:800}]});
  const early=g.sample(108),near=g.sample(400);
  expect(early.gazeX).toBeLessThan(-.8);
  expect(Math.abs(early.look)).toBeLessThan(.04);
  expect(near.look).toBe(-1);
  expect(near.gazeX).toBeCloseTo(0);
  expect(g.sample(g.length)).toEqual(neutral());
});

it("carries a continuous wave through repeat and releases on delay or hand change",()=>{
  const wave:PetStep={action:"wave",durationMs:920,parallel:[{action:"blink"}]};
  for(const steps of [[{...wave,repeat:2}],[wave,wave]]){
    const score=new PetScore({steps});
    for(let t=0;t<score.length;t+=13){
      if(t>365&&t<score.length-360)expect(score.sample(t).wave).toBeGreaterThan(.8);
    }
    expect(score.sample(919).wave).toBeCloseTo(score.sample(921).wave,3);
    expect(score.sample(320).blink).toBe(0);
    expect(score.sample(460).blink).toBe(1);
    expect(score.sample(score.length)).toEqual(neutral());
  }
  for(const next of [{...wave,delayMs:350},{...wave,side:"right" as const},{...wave,intensity:0}]){
    expect(new PetScore({steps:[wave,next]}).sample(920).wave).toBe(0);
  }
});

it("makes the idle windows finite, varied, and subordinate to the active task",()=>{
  expect(idleDelay(0)).toEqual(4395);
  expect(blinkAt(4500)).toBe(1);
  expect(blinkAt(8030)).toBe(1);
  expect(blinkAt(8320)).toBe(1);
  const poses=petAvatars.map(avatar=>{
    const activity=new PetActivity(avatar);
    const rest=activity.frame(11000,false);
    expect(idleDelay(11000)).toBe(0);
    expect(rest.breath).toBeGreaterThan(.5);
    expect(activity.frame(11000,true)).toEqual(neutral());
    expect(activity.frame(12000,false)).toEqual(neutral());
    activity.perform(sequence("nod"),10900);
    expect(activity.frame(11000,false).breath).toBe(0);
    return JSON.stringify(rest);
  });
  expect(new Set(poses).size).toBe(6);
  const calm=neutral();
  idleAccent(calm,11000,"catgirl",false);
  expect(calm.look).toBe(0);
  expect(calm.tilt).toBe(0);
  expect(throwPose(exitAt)).toEqual(neutral());
});

it("acknowledges a tap promptly, yields to a real reply and never tracks indefinitely",()=>{
  const a=new PetAttention();
  const look=(now:number)=>{const p=neutral();a.apply(p,now);return p;};
  a.aim(-.73,.42,0);
  expect(look(80).gazeX).toBeLessThan(-.3);
  a.aim(.7,.2,99,"hand");
  expect(look(194).hand).toBeGreaterThan(.2);
  expect(look(194).handR).toBe(0);
  expect(look(445)).toEqual(neutral());
  a.aim(-.6,-.3,510,"head");
  expect(look(589).blink).toBe(1);
  a.clear();
  expect(look(596)).toEqual(neutral());
});
