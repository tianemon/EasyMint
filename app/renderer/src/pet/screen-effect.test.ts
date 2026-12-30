import {expect,it} from "vitest";
import {sequence} from "@shared/mibo-pet";
import {screenPetContact} from "@shared/mibo-screen-effect";
import {screenPetBeats} from "./screen-effect-score";
import {fractureStrands} from "./screen-effect";
import {PetScore} from "./score";

it("starts the display effect exactly where the prop animation makes contact",()=>{
  const plan={steps:[
    {action:"hammer_crack" as const,durationMs:1200,repeat:2,delayMs:500,easing:"ease_in" as const},
    {action:"glass_climb" as const},{action:"rip_icon" as const},
  ]};
  const score=new PetScore(plan);
  const beats=screenPetBeats(plan);
  expect(beats.map(x=>x.kind)).toEqual(["fracture","fracture","tap","tear"]);
  expect(Math.abs(beats[1]!.at-beats[0]!.at-1200)).toBeLessThan(13);
  for(const {at,kind} of beats){
    const field={fracture:"hammer",tap:"glass",tear:"rip"} as const;
    expect(score.sample(at)[field[kind]]).toBeGreaterThanOrEqual(screenPetContact[kind]);
    expect(score.sample(at-12)[field[kind]]).toBeLessThan(screenPetContact[kind]);
  }
  expect(screenPetBeats(sequence("wave","joy","offer_bouquet"))).toEqual([]);
});

it.each([[1366,768,1210,665],[1920,1080,1770,970],[1920,1080,110,900],[1024,768,512,200]])(
  "lays nonuniform screen-scale roots and secondary fractures inside %s×%s", (w,h,x,y)=>{
    const origin={x,y};
    const strands=fractureStrands(w,h,origin);
    expect(strands).toEqual(fractureStrands(w,h,origin));
    expect(strands.filter(s=>s.points.length===3||s.points.length===4).length).toBeGreaterThan(14);
    expect(strands.filter(s=>s.width>1.1).length).toBeGreaterThan(10);
    const points=strands.flatMap(s=>s.points);
    expect(Math.max(...points.map(p=>Math.hypot(p.x,p.y)))).toBeGreaterThan(h*.60);
    expect(points.every(p=>p.x+x>=1&&p.x+x<w&&p.y+y>=1&&p.y+y<h)).toBe(true);
  });

it("keeps the hammer loaded during a hold and resolves each contact with the same easing as the pose",()=>{
  for(const easing of ["smooth","linear","ease_in","ease_out"] as const){
    const plan={steps:[{action:"hammer_crack" as const,durationMs:120,holdMs:200,delayMs:41,repeat:3,easing}]};
    const score=new PetScore(plan),beats=screenPetBeats(plan);
    expect(beats).toHaveLength(3);
    expect(score.sample(161).hammer).toBeCloseTo(.385,5);
    for(const [i,b]of beats.entries()){
      expect(b.at).toBeGreaterThan(241+320*i);
      expect(score.sample(b.at).hammer).toBeCloseTo(.53,5);
      expect(score.sample(b.at-.1).hammer).toBeLessThan(.53);
    }
  }
  expect(screenPetBeats({steps:[{action:"hammer_crack",intensity:0}]})).toEqual([]);
});

it("branches from fixed endpoints, stays inside the pane and changes the stress pattern for a second strike",async()=>{
  const {fracturePattern}=await import("./fracture");
  const make=(seed:number)=>fracturePattern(1240,836,{x:1109,y:707},seed,11);
  expect(make(51)).toEqual(make(51));
  expect(make(80).edges).not.toEqual(make(51).edges);
  for(let seed=1;seed<17;seed++){
    const x=seed%2?997:3,y=seed%3?749:3;
    const {edges,flakes}=fracturePattern(1000,750,{x,y},seed);
    const pts=[...edges,...flakes].flatMap(s=>s.points);
    expect(pts.every(p=>p.x+x>0&&p.x+x<1000&&p.y+y>0&&p.y+y<750)).toBe(true);
    expect(edges.every((e,i)=>e.time>=(edges[i-1]?.time??0))).toBe(true);
    expect(edges.at(-1)!.time).toBeGreaterThan(45);
    expect(edges.at(-1)!.time).toBeLessThan(320);
    expect(edges.length).toBeLessThan(2000);
  }
});
