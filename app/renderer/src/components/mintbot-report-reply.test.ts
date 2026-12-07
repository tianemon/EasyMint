// @vitest-environment happy-dom
import {act,createElement} from "react";
import {createRoot} from "react-dom/client";
import {it,expect,vi} from "vitest";
import {MintBotWindow} from "./MintBot";
import {uiI18n} from "../lib/i18n";

it("quotes the selected report from its bubble, sends the durable reference and clears the quote",async()=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  await uiI18n.changeLanguage("zh-CN");
  const send=vi.fn().mockResolvedValue("accepted");
  const old=window.electronAPI;
  const generation = "11111111-1111-4111-8111-111111111111";
  const instanceId = "22222222-2222-4222-8222-222222222222";
  const availability = async () => ({ link: { state: "connected", instanceId } });
  Object.assign(window,{electronAPI:{platform:"darwin",mintBot:{send,availability,onChange:()=>()=>{},activity:async()=>{},view:async()=>({
    profile:{name:"MiBo",style:"maid"},generation,sequence:2,busy:false,hasOlder:false,target:null,replyCount:0,draftAttachments:[],
    messages:[{ref:"first",noticeId:"csv-1",role:"assistant",text:"CSV 的报告"},{ref:"second",noticeId:"pdf-2",role:"assistant",text:"PDF 的报告"}]})}}});
  const el=document.createElement("div");document.body.append(el);const root=createRoot(el);
  try {
    await act(async()=>root.render(createElement(MintBotWindow)));
    const button=[...el.querySelectorAll("button")].find(item=>item.textContent==="回复");
    expect(button).toBeDefined();
    await act(async()=>button!.click());
    expect(el.querySelector(".mintbot-quoted span")?.textContent).toBe("CSV 的报告");
    const field=el.querySelector("textarea")!;
    await act(async()=>{Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value")!.set!.call(field,"第二点呢？");
      field.dispatchEvent(new Event("input",{bubbles:true}));});
    await act(async()=>{el.querySelector<HTMLButtonElement>(".send-btn")!.click();await vi.waitFor(()=>expect(send).toHaveBeenCalledOnce());});
    expect(send.mock.calls[0]?.[4]).toEqual({generation,sequence:2,instanceId,replyToNotice:"csv-1"});
    expect(el.querySelector(".mintbot-quoted")).toBeNull();
  } finally {await act(async()=>root.unmount());el.remove();Object.assign(window,{electronAPI:old});vi.unstubAllGlobals();}
});
