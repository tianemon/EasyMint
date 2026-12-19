// @vitest-environment happy-dom
import {beforeEach,describe,it,expect,vi} from "vitest";
import {mountResult} from "./mibo-result";
import html from "../mibo-result.html?raw";
import type {CompanionBubbleAPI} from "@shared/mibo-desktop-companion";
describe("companion quick reply",()=>{
  beforeEach(()=>{document.body.innerHTML=html.slice(html.indexOf("<article"),html.indexOf("</article>")+10);});
  it("renders safe Markdown, never auto-focuses, keeps the draft on failure and does not send on input",async()=>{
    const field=document.querySelector("input")!,button=document.querySelector<HTMLButtonElement>("#send")!;
    const api:CompanionBubbleAPI={read:async()=>({body:`## 完成

**通过** · [报告](https://example.test/)

<img src=x onerror="alert(1)">`,title:"MiBo",reply:"Reply",send:"Send",dismiss:"Close",error:"Retry",platform:"darwin",nativeMaterial:true}),
      reply:vi.fn(async()=>false),dismiss:vi.fn(async()=>{})};
    await mountResult(api,document);
    expect(document.documentElement.hasAttribute("data-native-material")).toBe(true);
    expect(document.activeElement).not.toBe(field);
    expect(button.querySelector("svg path")?.getAttribute("d")).toBe("M1 1l14 7-14 7 4-7-4-7z");
    expect(document.querySelector("#dismiss svg.lucide-x")).not.toBeNull();
    expect(Array.from(document.querySelectorAll("#body strong"), node => node.textContent)).toEqual(["完成","通过"]);
    expect(document.querySelector("#body")!.textContent).toContain("报告");
    expect(document.querySelector("#body a, #body img")).toBeNull();
    field.value="A reply";field.dispatchEvent(new Event("input"));
    expect(button.disabled).toBe(false);expect(api.reply).not.toHaveBeenCalled();
    document.querySelector("form")!.dispatchEvent(new Event("submit",{cancelable:true}));
    await Promise.resolve();
    expect(api.reply).toHaveBeenCalledWith("A reply");
    expect(field.value).toBe("A reply");expect(field.readOnly).toBe(false);
    expect(document.querySelector("small")!.hidden).toBe(false);
  });
});
