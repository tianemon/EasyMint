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
