// @vitest-environment happy-dom
import {act,createElement} from "react";
import{createRoot}from"react-dom/client";
import{expect,it,vi}from"vitest";
import{SessionStatsPopup}from"./SessionStatsPopup";
it("keeps account balance queries out of the context-ring statistics popup",async()=>{
 vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
 const fetchBalance=vi.fn().mockResolvedValue({balance_infos:[{currency:"CNY",total_balance:"123.45"}]});
 Object.assign(window,{electronAPI:{agent:{sessionStats:vi.fn().mockResolvedValue(null)},settings:{fetchBalance}}});
 const node=document.createElement("div"),anchor=document.createElement("button");document.body.append(node,anchor);const root=createRoot(node);
 try{await act(async()=>root.render(createElement(SessionStatsPopup,{anchor,sessionId:"stats",projectPath:"/fixture",onClose:()=>{}})));
  expect(fetchBalance).not.toHaveBeenCalled();expect(document.body.textContent).not.toContain("账户余额");expect(document.body.textContent).not.toContain("123.45");
 }finally{await act(async()=>root.unmount());node.remove();anchor.remove();vi.unstubAllGlobals();}
});

it("opens above the ring, aligns counts on the right and uses the row font for compaction",async()=>{
 vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
 Object.assign(window,{electronAPI:{agent:{sessionStats:vi.fn().mockResolvedValue({
  userMessages:1,assistantMessages:10,toolCalls:17,totalMessages:29,tokens:{}
 })}}});
 const node=document.createElement("div"),anchor=document.createElement("button");document.body.append(node,anchor);const root=createRoot(node);
 const rect=vi.spyOn(HTMLElement.prototype,"getBoundingClientRect").mockImplementation(function(this:HTMLElement){
  return this===anchor ? new DOMRect(400,520,24,24) : new DOMRect(0,0,230,240);
 });
 const compress=vi.fn();
 try{
  await act(async()=>root.render(createElement(SessionStatsPopup,{anchor,sessionId:"stats",projectPath:"/fixture",onClose:()=>{},onCompress:compress})));
  const popup=document.querySelector<HTMLElement>('[aria-label="会话统计"]')!;
  expect(popup.style.left).toBe("297px");
  expect(popup.style.bottom).toBe(`${window.innerHeight-520+8}px`);
  expect(popup.style.maxHeight).toBe("504px");
  expect(["px-3","pt-1","pb-2.5"].every(cls=>popup.classList.contains(cls))).toBe(true);
  expect(popup.firstElementChild?.classList.contains("session-stats-header")).toBe(true);
  const rows=Array.from(popup.querySelectorAll(".justify-between")).filter(el=>["用户消息","AI 回复","工具调用","三项合计"].includes(el.firstElementChild?.textContent??""));
  expect(rows.map(el=>Array.from(el.children,child=>child.textContent))).toEqual([["用户消息","1"],["AI 回复","10"],["工具调用","17"],["三项合计","28"]]);
  expect(rows.every(el=>el.lastElementChild?.classList.contains("text-right"))).toBe(true);
  const button=Array.from(popup.querySelectorAll("button")).find(el=>el.textContent==="压缩会话")!;
  expect(button.classList.contains("text-xs")).toBe(true);
  await act(async()=>button.click());
  expect(compress).toHaveBeenCalledOnce();
 }finally{await act(async()=>root.unmount());rect.mockRestore();node.remove();anchor.remove();vi.unstubAllGlobals();}
});
