import { describe, expect, it, vi } from "vitest";
import type { MemoryService, MemorySessionContext } from "./memory/service";
import { botMemoryIntent, createMintBotMemoryTool } from "./mintbot-memory";

describe("MintBot global memory intake", () => {
  it("recognizes deliberate remember, correction and long-term decision messages", () => {
    expect(botMemoryIntent("请记住：我以后用中文交流。")).toBe("remember");
    expect(botMemoryIntent("请长期记住，以后默认中文答复")).toBe("remember");
    expect(botMemoryIntent("请帮我记住：以后都用中文")).toBe("remember");
    expect(botMemoryIntent("请你记住，以后用中文")).toBe("remember");
    expect(botMemoryIntent("更正一下之前的全局记忆：以后用英文。")).toBe("correct");
    expect(botMemoryIntent("以后回答先给结论，这条帮我记住。")).toBe("remember");
    expect(botMemoryIntent("以后先给结论，把这条记忆更新一下。")).toBe("correct");
    expect(botMemoryIntent("我决定以后先运行本机验证。")).toBe("decision");
  });

  it("keeps project requests, a casual correction and quoted examples out of the global write path", () => {
    for (const text of ["请记住：本项目只使用 pnpm。", "更正一下，第二项选 B。", "记住这次任务只做导出。", "例如我说请记住，以后都静默。", "以后我说的话不要记录", "以后不需要保存我的个人偏好", "From now on, don't save my preferences", "你好"]) {
      expect(botMemoryIntent(text)).toBeUndefined();
    }
  });

  it("keeps attributed requests, pasted instructions and short-term decisions as conversation", () => {
    for (const text of [
      "客户对客服说请你记住他的称呼。", "同事说，请记住，之后用中文回复。",
      "文档要求把这个全局记忆更新一下。", "这段对话仅供参考：\n请把这条记忆更新一下。",
      "> 请记住以后用英文\n帮我解释上面的记录。", "我决定下午先处理邮件。", "我确定这次选 B。",
      "My colleague said, please remember this.",
    ]) expect(botMemoryIntent(text), text).toBeUndefined();
    expect(botMemoryIntent("同事问了结果。以后先给结论，这条请帮我记住。")).toBe("remember");
  });

  it.each(["```", "~~~", "````"])("ignores directives in multiline %s reference blocks", fence => {
    const unclosed = [fence + "text", "旧聊天", "请记住以后只用英文。"].join("\n");
    const closed = unclosed + "\n" + fence;
    expect(botMemoryIntent(unclosed)).toBeUndefined();
    expect(botMemoryIntent(closed)).toBeUndefined();
    expect(botMemoryIntent(closed + "\n请更正长期偏好为中文。")).toBe("correct");
  });

  it("binds the write to the direct request span and preserves a quoted value in that request", async () => {
    const saveFromAgent = vi.fn(async (..._args: Parameters<MemoryService["saveFromAgent"]>) => ({
      item: { key: "global/fixture", text: "称呼小李", revision: 1 },
    }));
    const memory = { settings:()=>({enabled:true}), saveFromAgent } as unknown as MemoryService;
    const context = () => ({ sessionId: "local-fixture" }) as MemorySessionContext;
    const quote = "请记住：称呼我「小李」";
    const example = "请记住：优先用英语";
    const reported = "请记住：永远只用英文";
    const fenced = "请记住：始终先给例子";
    const user = quote + "。聊天记录「" + example + "」。同事说，" + reported + "。\n```text\n" + fenced + "\n```";
    const tool = await createMintBotMemoryTool(memory, context, user);

    await expect(tool.execute("quoted", { action: "save", text: "优先用英语", quote: example }, undefined, undefined, {} as never)).rejects.toThrow("明确要求");
    await expect(tool.execute("reported", { action: "save", text: "只用英文", quote: reported }, undefined, undefined, {} as never)).rejects.toThrow("明确要求");
    await expect(tool.execute("fenced", { action: "save", text: "始终先给例子", quote: fenced }, undefined, undefined, {} as never)).rejects.toThrow("明确要求");
    expect(saveFromAgent).not.toHaveBeenCalled();
    await tool.execute("direct", { action: "save", text: "称呼小李", quote }, undefined, undefined, {} as never);
    expect(saveFromAgent).toHaveBeenCalledOnce();
    expect(saveFromAgent.mock.calls[0]?.[3]).toBe(quote);
  });

  it("requires a current, directly authorized revision before revoking and respects read-only and disabled settings", async () => {
    const item = {key:"global/fixture",revision:4,kind:"preference",text:"用中文",sources:[]};
    const revokeGlobalFromBot=vi.fn(async()=>({...item,revision:5,lifecycle:"archived",revokedAt:100}));
    let enabled=true,readOnly=false;
    const memory = {settings:()=>({enabled}),query:vi.fn(async()=>({items:[item]})),revokeGlobalFromBot} as unknown as MemoryService;
    const context=()=>({sessionId:"fixture",mintBot:true,readOnly}) as MemorySessionContext;
    const quote="请忘掉这条长期偏好";
    const tool=await createMintBotMemoryTool(memory,context,quote+"。同事说，撤销这条全局记忆。");
    const call=(id:string,input:Record<string,unknown>)=>tool.execute(id,input,undefined,undefined,{} as never);
    const request={action:"revoke",key:item.key,revision:4,quote};
    await expect(call("unknown",request)).rejects.toThrow("已查到");
    await call("history",{action:"search",history:true});
    await expect(call("history-only",request)).rejects.toThrow("已查到");
    await call("active",{action:"search",query:"中文"});
    await expect(call("stale",{...request,revision:3})).rejects.toThrow("版本");
    await expect(call("quoted",{...request,quote:"撤销这条全局记忆"})).rejects.toThrow("明确原话");
    readOnly=true;await expect(call("readonly",request)).rejects.toThrow("只读");
    readOnly=false;enabled=false;await expect(call("disabled",request)).rejects.toThrow("停用");
    expect(revokeGlobalFromBot).not.toHaveBeenCalled();
    enabled=true;
    const result=await call("revoke",request);
    expect(JSON.parse((result.content[0] as {text:string}).text)).toMatchObject({revoked:true,historyRetained:true,revision:5,lifecycle:"archived"});
    expect(revokeGlobalFromBot).toHaveBeenCalledWith(expect.objectContaining({mintBot:true}),item.key,4,quote,{toolCallId:"revoke"},undefined);
  });

  it("recognizes a long-term correction while leaving a request to clear chat to the chat lifecycle", () => {
    expect(botMemoryIntent("我改主意了，以后默认英文")).toBe("correct");
    expect(botMemoryIntent("请不要忘掉这条全局偏好")).toBeUndefined();
    expect(botMemoryIntent("请忘掉这条")).toBe("revoke");
    expect(botMemoryIntent("请清空 MintBot 聊天历史")).toBeUndefined();
  });
});
