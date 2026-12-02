import { describe, expect, it } from "vitest";
import { botMemoryIntent } from "./mintbot-memory";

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

  it("recognizes a long-term correction while leaving a request to clear chat to the chat lifecycle", () => {
    expect(botMemoryIntent("我改主意了，以后默认英文")).toBe("correct");
    expect(botMemoryIntent("请不要忘掉这条全局偏好")).toBeUndefined();
    expect(botMemoryIntent("请忘掉这条")).toBe("revoke");
    expect(botMemoryIntent("请清空 MintBot 聊天历史")).toBeUndefined();
  });
});
