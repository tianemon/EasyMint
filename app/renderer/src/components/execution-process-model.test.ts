import { describe, expect, it } from "vitest";
import { buildRunningProcessSlices } from "./chat-running-process";
import { buildTurnPresentations } from "./chat-turn-presentation";
import { buildProcessRecords, completedProcessChunks } from "./execution-process-model";
import { toolActivity } from "./tool-activity";
import { mapSessionMessages, mergeAssistantSnapshot, mergeToolResultImages, toolResultEntry, type ChatMessage } from "./chat-utils";
import type { StreamEntry } from "./StreamPanel";
const ai = (id: number, entries: StreamEntry[], patch: Partial<ChatMessage> = {}): ChatMessage => ({ id, role: "ai", timestamp: id, entries, ...patch });
const call: StreamEntry = { kind: "tool_use", id: "read", name: "read", input: {path:"/project/ChatBlocks.tsx"}, timestamp: 0, collapsed: true };
const text: StreamEntry = { kind: "text", text: "intermediate", timestamp: 1 };
const result: StreamEntry = { kind: "tool_result", toolUseId: "read", content: "file content", isError: false, timestamp: 2 };

it("renders the renamed delegation tool and historical calls as the same activity", () => {
  expect(toolActivity("subAgent", {description:"复核"}, "running")).toMatchObject({action:"delegate",icon:"subAgent"});
  expect(toolActivity("task", {description:"复核"}, "running")).toEqual(toolActivity("subAgent", {description:"复核"}, "running"));
});
describe("process records and original message ownership", () => {
  it("restores encoded user input as a folded process item without needing an upload path", () => {
    const image = { type: "image" as const, mimeType: "image/png", data: "YWJj" };
    const messages = mapSessionMessages([
      { type: "user", uuid: "u", message: { timestamp: 1, content: [image] } },
      { type: "assistant", uuid: "a", message: { timestamp: 2, stopReason: "stop", content: [{ type: "text", text: "Done" }] } },
    ]);
    const before = structuredClone(messages);
    const turns = buildTurnPresentations(messages, false);
    const chunks = completedProcessChunks(messages, turns).get(1)!;
    const records = buildProcessRecords(chunks, false);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ icon: "inline_image", imageResult: { images: [image], count: 1 } });
    expect(turns.get(1)?.finalEntries.get(1)).toEqual(messages[1]!.entries);
    expect(messages).toEqual(before);
  });

  it("associates separate user images with their following assistant segments during a steer", () => {
    const first = { type: "image" as const, mimeType: "image/png", data: "YQ==" };
    const second = { type: "image" as const, mimeType: "image/jpeg", data: "Yg==" };
    const messages: ChatMessage[] = [
      { id: 1, role: "user", timestamp: 1, inputImages: [first] },
      ai(2, [call, result], { stopReason: "toolUse" }),
      { id: 3, role: "user", timestamp: 3, inputImages: [second] },
      ai(4, [text], { stopReason: "stop", turnOutcome: "completed" }),
    ];
    const turns = buildTurnPresentations(messages, false);
    expect(turns.get(1)?.inputImages?.get(1)?.[0]?.images).toEqual([first]);
    expect(turns.get(1)?.inputImages?.get(3)?.[0]?.images).toEqual([second]);
    const chunks = completedProcessChunks(messages, turns).get(1)!;
    expect(chunks.flatMap(chunk => chunk.entries).filter(entry => entry.kind === "image_input")).toHaveLength(2);
  });
  it("reconstructs encoded images from historical tool results and keeps them inside the completed process", () => {
    const image = { type: "image" as const, mimeType: "image/png", data: "YWJj" };
    const messages = mapSessionMessages([
      { type: "assistant", uuid: "a", message: { timestamp: 1, stopReason: "toolUse", content: [{ type: "tool_use", id: "read", name: "read", input: { path: "/missing.png" } }] } },
      { type: "toolResult", uuid: "b", message: { timestamp: 2, toolCallId: "read", toolName: "read", isError: false, content: [{ type: "text", text: "Read image" }, image] } },
      { type: "assistant", uuid: "c", message: { timestamp: 3, stopReason: "stop", content: [{ type: "text", text: "Done" }] } },
    ]);
    const result = messages[0]!.entries!.find(entry => entry.kind === "tool_result")!;
    expect(result).toMatchObject({ images: [image], imageCount: 1 });
    const turns = buildTurnPresentations(messages, false);
    const chunks = completedProcessChunks(messages, turns).get(0)!;
    const records = buildProcessRecords(chunks, false);
    expect(records).toHaveLength(2);
    expect(records[1]).toMatchObject({ icon: "inline_image", imageResult: { images: [image], count: 1 } });
    expect(turns.get(0)?.finalEntries.get(1)).toEqual(messages[1]!.entries);
  });

  it("does not let metadata-only replay erase already-received encoded images", () => {
    const image = { type: "image" as const, mimeType: "image/png", data: "YWJj" };
    const live = toolResultEntry({ toolCallId: "read", images: [image], imageCount: 1 });
    const replay = toolResultEntry({ toolCallId: "read", imageCount: 1 });
    expect(mergeToolResultImages(live, replay)).toMatchObject({ images: [image], imageCount: 1 });
    expect(mergeAssistantSnapshot([call, live], [call, text])).toContainEqual(live);
  });
  it("attaches late results to the original call even after an intermediate conclusion", () => {
    const messages = [ai(1, [call, text], { stopReason: "toolUse" }), ai(2, [result, { ...text, text: "continued" }], { streaming: true })];
    const rows = buildRunningProcessSlices(messages, buildTurnPresentations(messages, true));
    expect(rows.get(0)?.[0]?.entries).toEqual([call, result]);
    expect(rows.get(1)?.flatMap(slice => slice.entries)).toEqual([messages[1]!.entries![1]]);
    const records = buildProcessRecords(rows.get(0)![0]!.chunks!, true);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ state: "done", message: messages[0], entries: [call, result] });
  });
  it("does not label failed, cancelled, or missing results as successful", () => {
    const message = ai(1, [call]);
    const chunks = [{ message, entries: [call] }];
    expect(buildProcessRecords(chunks, true)[0]?.state).toBe("running");
    expect(buildProcessRecords(chunks, false, "cancelled")[0]?.state).toBe("cancelled");
    expect(buildProcessRecords(chunks, false)[0]?.state).toBe("unfinished");
    const failed = buildProcessRecords([{ message, entries: [call, { ...result, isError: true }] }], false)[0]!;
    expect(failed.state).toBe("failed");
    expect(failed.text).toContain("失败");
    expect(failed.text).not.toContain("已读取");
  });
  it("keeps nested tool state and command details without inventing a success", () => {
    const nested: StreamEntry = { ...call, nestedCalls: { complete: false, calls: [
      {id:"a",name:"bash",arguments:{command:"npm test"},status:"ok"},
      {id:"b",name:"grep",arguments:{pattern:"FIXME",path:"src"},status:"unfinished"},
    ] } };
    const records = buildProcessRecords([{message:ai(1,[nested]), entries:[nested]}], false, "cancelled");
    expect(records.map(record => record.state)).toEqual(["cancelled", "done", "cancelled"]);
    expect(records[1]?.text).toContain("npm test");
    expect(records[2]?.text).toContain("FIXME");
  });
  it("does not keep old thinking or a returned tool's unfinished nested call spinning", () => {
    const thought: StreamEntry = { kind: "thinking", text: "earlier reasoning", timestamp: 0 };
    const message = ai(1, [thought, text], { streaming: true });
    expect(buildProcessRecords([{ message, entries: [thought] }], true)[0]?.state).toBe("done");
    const returned: StreamEntry = { ...result, nestedCalls: {complete:false,calls:[{id:"nested",name:"read",status:"unfinished"}]} };
    expect(buildProcessRecords([{message:ai(1,[call,returned]),entries:[call,returned]}],true).map(record=>record.state)).toEqual(["done","unfinished"]);
  });
  it("collects the unified completed process and leaves final content in its source row", () => {
    const final: StreamEntry = { kind: "text", text: "answer", phase: "final_answer", timestamp: 3 };
    const messages = [ai(1, [call, result, text], { stopReason:"toolUse" }), ai(2, [final], {stopReason:"stop",turnOutcome:"completed"})];
    const before = structuredClone(messages);
    const turn = buildTurnPresentations(messages, false);
    const chunks = completedProcessChunks(messages, turn).get(0)!;
    expect(chunks).toHaveLength(1);
    expect(chunks[0]?.message).toBe(messages[0]);
    expect(chunks.flatMap(chunk => chunk.entries)).toEqual([call, result, text]);
    expect(turn.get(0)?.finalEntries.get(1)).toEqual([final]);
    expect(messages).toEqual(before);
  });
});

it("formats natural actions, search terms, aliases and full paths", () => {
  expect(toolActivity("read", { path: "/project/ChatBlocks.tsx" })).toMatchObject({ text:"正在读取 ChatBlocks.tsx", fullText:"正在读取 /project/ChatBlocks.tsx", icon:"read" });
  expect(toolActivity("grep", {pattern:"ask_user|question",path:"/project/src"}).text).toContain("src 中的“ask_user|question”");
  expect(toolActivity("ls", {path:"src"}).text).toBe("正在列出文件 src");
  expect(toolActivity("web_search", {query:"SDK"}).text).toBe("正在搜索网页 SDK");
  expect(toolActivity("powershell", {command:"Get-ChildItem\n-Force"}).text).toBe("正在运行命令 Get-ChildItem -Force");
  expect(toolActivity("mcp__github__search", {}).text).toContain("mcp__github__search");
});

it("describes both knowledge families, summary maintenance and historical aliases", () => {
  expect(toolActivity("memory", { action: "read_summary" })).toMatchObject({ text: "正在查看记忆摘要", icon: "memory" });
  expect(toolActivity("memory", { action: "write_summary" }, "done").text).toBe("已整理记忆摘要");
  expect(toolActivity("experience", { action: "invalidate" }, "failed")).toMatchObject({ text: "标记经验失效失败", icon: "experience" });
  expect(toolActivity("experience", { action: "search", query: "受控比较" }).text).toBe("正在搜索经验 受控比较");
  expect(toolActivity("learn", {}, "done").text).toBe("已保存经验");
  expect(toolActivity("search_experiences", {}, "cancelled").text).toBe("已取消搜索经验");
});

it("preserves nested records directly, without fabricating ordinary pending tool calls", () => {
  const nested = {id:"child",name:"bash",arguments:{command:"npm test"},status:"error" as const,durationMs:7,error:"child-specific-error"};
  const parent: StreamEntry={...call,name:"codemode",durationMs:900,imagePath:"/parent.png",nestedCalls:{complete:true,calls:[nested]}};
  const message=ai(1,[parent]);
  const child=buildProcessRecords([{message,entries:[parent]}],false)[1]!;
  expect(child.state).toBe("failed");
  expect(child.entries).toEqual([]);
  expect(child.nested).toBe(nested);
  expect(child.nested?.durationMs).toBe(7);
  expect(child.nested?.error).toBe("child-specific-error");
  expect(child.message).toBe(message);
});
it("keeps original multiline commands in full tooltips while rendering a single-line summary",()=>{
  const command="printf 'a\nb'";
  const activity=toolActivity("bash",{command});
  expect(activity.text).not.toContain("\n");
  expect(activity.fullText).toContain(command);
});
