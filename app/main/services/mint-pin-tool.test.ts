import {expect,it,vi} from "vitest";
import {createMintPinTool} from "./mint-pin-tool";
import type {SessionManager} from "./pi-sdk";

vi.mock("./pin-service",()=>({getPins:()=>[]}));
it("filters finished replies before applying the requested count and shows late matches",async()=>{
  const branch=Array.from({length:32},(_,i)=>({id:String(i),type:"message",message:{role:"assistant",stopReason:"stop",content:[
    {type:"text",text:"正文".repeat(200)+(i<3?"TARGET":"OTHER")},
  ]}}));
  const manager={getSessionId:()=>"session",getCwd:()=>"/test",getBranch:()=>branch} as unknown as SessionManager;
  const {tool}=createMintPinTool(manager,"/test");
  const list=async(args:object)=>{
    const result=await tool.execute("id",{action:"list",...args},undefined,undefined,{} as never);
    return JSON.parse((result.content[0] as {text:string}).text);
  };
  expect((await list({})).replies).toHaveLength(25);
  const found=await list({query:"target",limit:2});
  expect(found.replies).toMatchObject([{entryId:"1",preview:expect.stringContaining("TARGET")},{entryId:"2"}]);
  expect((await list({query:"target",before:found.before})).replies).toMatchObject([{entryId:"0"}]);
});
