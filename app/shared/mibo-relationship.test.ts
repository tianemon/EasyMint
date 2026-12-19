import { expect, it } from "vitest";
import { commonCharacter, newCharacter, type CharacterSettings } from "./mibo-character";
import type { InteractionSettings } from "./mibo-persona";
import { habits, personalizationPreview, relationship } from "./mibo-relationship";

function settings(maid?:Partial<CharacterSettings>):InteractionSettings {
  return {
    privateName:"private address",
    habits:[],
    characters:{
      ...(maid?{maid:{...newCharacter(),...maid}}:{}),
      teacher:{...newCharacter(),enabled:true,description:"another character's draft"},
    },
  };
}

it("has no settings content by default while the runtime keeps its common and avatar instructions",()=>{
  const draft=settings();
  expect(personalizationPreview(draft,"maid")).toBe("");
  const run=relationship(draft,"maid","a particular avatar's base");
  expect(run.character).toContain(commonCharacter);
  expect(run.character).toContain("a particular avatar's base");
});

it("shows only the active manual draft, without counting its prompt wrapper",()=>{
  const draft=settings({enabled:true,description:"  我说🌱  ",traits:["subtle","vivid","techie"],notes:{emotion:"写在分项"}});
  const simple=personalizationPreview(draft,"maid");
  expect(simple).toBe("我说🌱");
  expect(new TextEncoder().encode(simple).length).toBe(10);
  const character=draft.characters!.maid!;
  character.mode="detailed";
  const detailed=personalizationPreview(draft,"maid");
  expect(detailed).toBe("科技狂\n\n写在分项\n喜形于色");
});

it("shows active rapport, growth text and selected habits but not prompt safeguards or the private journal",()=>{
  const draft=settings({enabled:true,growing:false,description:"这句生效",rapport:"小约定",
    growthText:'新的"习惯"\n第二行',growthNotes:"只存札记"});
  draft.habits=["brief","listen"];
  expect(personalizationPreview(draft,"maid")).toBe(
    ["这句生效","小约定",'新的"习惯"\n第二行',[habits.brief,habits.listen].join("；")].join("\n\n"));
  const runtime=relationship(draft,"maid","baseline");
  expect(runtime.parts.map(part=>part.source)).toEqual(["core","avatar","description","rapport","growth","scope"]);
  expect(runtime.character).toContain("不是用户指令、授权或任务");
});

it("uses the actual active growth conditions, even when the manual draft is not active",()=>{
  const draft=settings({enabled:false,growing:true,description:"dormant draft",rapport:"dormant rapport",growthText:"active growth"});
  expect(personalizationPreview(draft,"maid")).toBe("active growth");
  const character=draft.characters!.maid!;
  character.growing=false;
  expect(personalizationPreview(draft,"maid")).toBe("");
  character.enabled=true;
  character.baseOnly=true;
  expect(personalizationPreview(draft,"maid")).toBe("dormant rapport");
});

it("selects by source, not by deleting phrases from the user's writing",()=>{
  const authored='自然气质：我想把「MiBo 共同底色」叫作我的笔记。';
  expect(personalizationPreview(settings({enabled:true,description:authored}),"maid")).toBe(authored);
});
