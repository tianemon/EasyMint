import {expect,it,vi} from "vitest";
import {assembleMiBoMainTools} from "./mibo-modules";
import type {ToolDefinition} from "./pi-sdk";

function fixture(){
  const execute=vi.fn(async()=>({content:[{type:"text" as const,text:"ok"}],details:{}}));
  const tool=(name:string):ToolDefinition=>({name,label:name,description:name,parameters:{type:"object",properties:{}},execute});
  const parts:Parameters<typeof assembleMiBoMainTools>[0]={
    core:[tool("mibo_todo")],topic:tool("mintbot_topic"),projects:[tool("create_project_session")],
    images:[tool("generate_image")],web:[tool("web_search")],pasted:tool("read_pasted_text_attachment"),
    memory:[],schedules:[],actions:[],candidates:[],pet:[],handbook:tool("mibo_handbook"),note:tool("note_follow_up"),
  };
  const scope:Parameters<typeof assembleMiBoMainTools>[1]={
    host:{hostRuntime:{hosting:"standalone",listenScope:"network",platform:"linux"}},
    userTurn:true,taskEvent:false,restrictedEvent:false,hasRequest:true,enabled:()=>true,canUseProjects:()=>true,bind:t=>t,
  };
  return {parts,scope,execute};
}
const invoke=(tools:ToolDefinition[],name:string)=>tools.find(t=>t.name===name)!.execute("id",{},undefined,undefined,{} as never);

it("keeps the original permission ceiling and observes revocation without changing declarations",async()=>{
  const {parts,scope,execute}=fixture();
  let allowed=false;
  scope.canUseProjects=()=>allowed;
  const first=assembleMiBoMainTools(parts,scope);
  allowed=true;
  await expect(invoke(first,"create_project_session")).rejects.toThrow("仅获准聊天");
  const second=assembleMiBoMainTools(parts,scope);
  expect(second.map(t=>t.name)).toEqual(first.map(t=>t.name));
  allowed=false;
  await expect(invoke(second,"create_project_session")).rejects.toThrow("仅获准聊天");
  expect(execute).not.toHaveBeenCalled();
  await invoke(second,"generate_image");
  expect(execute).toHaveBeenCalledOnce();
});

it("exposes exactly one follow-up handler and rejects collisions across groups",async()=>{
  const {parts,scope,execute}=fixture();
  scope.userTurn=false;
  scope.review={automatic:false,canNote:true};
  const review=assembleMiBoMainTools(parts,scope);
  expect(review.filter(t=>t.name==="note_follow_up")).toHaveLength(1);
  await expect(invoke(review,"generate_image")).rejects.toThrow("授权");
  await invoke(review,"note_follow_up");
  expect(execute).toHaveBeenCalledOnce();
  scope.review={automatic:true,canNote:false};
  const isolated=assembleMiBoMainTools(parts,scope);
  expect(isolated.map(t=>t.name)).toEqual(["note_follow_up"]);
  await expect(invoke(isolated,"note_follow_up")).rejects.toThrow("授权");
  expect(()=>assembleMiBoMainTools({...parts,pet:parts.images},{...scope,review:undefined})).toThrow("重复注册");
});
