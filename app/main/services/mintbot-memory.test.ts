import {expect,it} from "vitest";
import {botMemoryEditArgs,botMemoryReadArgs,editBotMemory,readBotMemory} from "./mintbot-memory";

const snapshot={revision:"current",content:"# 旧标题\r\n\r\n这是一句话。\r\n下一句。\r\n\r\n另一段。\r\n"};
it("reads complete bytes or matching verbatim passages, without category or global routing",()=>{
  expect(readBotMemory(snapshot)).toEqual(snapshot);
  expect(readBotMemory(snapshot,"下一句")).toEqual({revision:"current",matches:["这是一句话。\r\n下一句。"]});
  expect(readBotMemory(snapshot,"没有")).toEqual({revision:"current",matches:[]});
  expect(botMemoryReadArgs.safeParse({scope:"global"}).success).toBe(false);
  expect(botMemoryReadArgs.safeParse({keyword:" "}).success).toBe(false);
});
it("edits unique exact fragments, including multi-paragraph and empty replacements",()=>{
  expect(editBotMemory(snapshot,{mode:"replace",revision:"current",before:"一句话",after:"两句话"}))
    .toBe(snapshot.content.replace("一句话","两句话"));
  const before="下一句。\r\n\r\n另一段。";
  expect(editBotMemory(snapshot,{mode:"replace",revision:"current",before,after:""}))
    .toBe(snapshot.content.replace(before,""));
  expect(editBotMemory(snapshot,{mode:"replace_all",revision:"current",content:""})).toBe("");
  expect(()=>editBotMemory(snapshot,{mode:"replace",revision:"stale",before:"下一句",after:""})).toThrow("已更新");
  expect(()=>editBotMemory({...snapshot,content:"aaa"},{mode:"replace",revision:"current",before:"aa",after:""})).toThrow("不唯一");
  expect(botMemoryEditArgs.safeParse({revision:"current",content:"错误覆盖"}).success).toBe(false);
});
