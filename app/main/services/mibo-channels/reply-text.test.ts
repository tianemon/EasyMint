import { expect, it } from "vitest";
import { channelPlainText, hasNativeMarkdown } from "./reply-text";

it.each(["你好，已收到。","https://example.org/help?q=one",String.raw`公式 \(x_1+\frac{1}{2}\)`,"$5 到 $10","snake_case"] )("does not rewrite plain text or formula-only material: %s",text=>{
  expect(hasNativeMarkdown(text)).toBe(false);
  expect(channelPlainText(text)).toBe(text);
});

it("keeps equations, URLs and fenced/inline literal code while normalizing presentation",()=>{
  const code=["~~~ts","const s = '$$no_formula$$';  ","~~~"].join("\n");
  const text=["## 标题","**加粗**：[文档](https://example.org/guide)","| A | B |\n|---|---|\n| 1 | 2 |",
    "1. 第一条\n2. 第二条","- [x] 看完","$$\n\\frac{a_b}{c_d}\n$$",code,"行内 `a_b * C`"].join("\n\n");
  expect(hasNativeMarkdown(text)).toBe(true);
  const plain=channelPlainText(text);
  expect(plain).toContain("加粗：文档 (https://example.org/guide)");
  expect(plain).toContain("A：1；B：2");
  expect(plain).toContain("1. 第一条\n2. 第二条");
  expect(plain).toContain("- [x] 看完");
  expect(plain).toContain("$$\n\\frac{a_b}{c_d}\n$$");
  expect(plain).toContain(code);
  expect(plain).toContain("`a_b * C`");
});

it("cannot make images or app/file commands activate via a Markdown upgrade",()=>{
  const text="# 标题\n\n[私有路径](file:///private/path)\n\n![图](https://example.org/pixel)\n\n[文档](https://u:p@example.org)";
  expect(hasNativeMarkdown(text)).toBe(false);
  expect(channelPlainText(text)).toBe("标题\n\n私有路径\n\n图\n\n文档");
  expect(hasNativeMarkdown("**私聊** <at user_id=\"all\">all</at>")).toBe(false);
});

it("preserves ambiguous or wide tables instead of dropping ambiguous or extra cells",()=>{
  const extra="| A | B |\n|---|---|\n| 1 | 2 | 3 |";
  const missing="| A | B |\n|---|---|\n| only one |";
  const duplicate="| A | A |\n|---|---|\n| 1 | 2 |";
  const wide="| A | B | C | D | E | F |\n|---|---|---|---|---|---|\n|1|2|3|4|5|6|";
  for(const table of [extra,missing,duplicate,wide]) expect(channelPlainText(table)).toBe(table);
});

it("retains each public assistant segment and never copies provider errors, reasoning or tool data into sent text", async () => {
  const {channelModelOutput}=await import("./reply-text");
  const session={sessionManager:{getBranch:()=>[
    {id:"old",type:"message",message:{role:"assistant",stopReason:"stop",content:[{type:"text",text:"前一轮"}]}},
    {id:"note",type:"custom_message",content:"渠道事件"},
    {id:"tool",type:"message",message:{role:"assistant",stopReason:"toolUse",content:[
      {type:"text",text:"核实到的现象"}, {type:"thinking",thinking:"不外发"}, {type:"toolCall",arguments:{private:"不外发"}},
    ]}},
    {id:"done",type:"message",message:{role:"assistant",stopReason:"error",errorMessage:"private endpoint",content:[
      {type:"text",text:"已生成的最后一段"},
    ]}},
  ]}} as unknown as Parameters<typeof channelModelOutput>[0];
  expect(channelModelOutput(session,"old")).toBe("[回复生成中断，以下仅保留已生成内容]\n\n核实到的现象\n\n已生成的最后一段");
  expect(channelModelOutput(session,"missing")).toBeUndefined();
});
