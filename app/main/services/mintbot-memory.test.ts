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
});
