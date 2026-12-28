import { fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, it, vi } from "vitest";
import type { ToolDefinition } from "../pi-sdk";
import { memoryFile } from "../memory/markdown";
import { writeDocument } from "../memory/document-store";
import type { ServiceFixture } from "../mintbot-service.test";

export function registerResearch({ fixture, call, sendMessage, busy, botRoot, taskFile, readTaskRows, createTestJournal }: ServiceFixture) {
  it("binds a research worker's memory to the named project and retains that grant on continuation", async () => {
    const target = path.join(fixture.directory, "blue-project");
    mkdirSync(target);
    fixture.extraProjects.push({id:"blue",name:"蓝杉",path:target,exists:true});
    writeDocument(memoryFile(fixture.directory,"blue"), "- 蓝杉的验收约定");
    writeDocument(memoryFile(fixture.directory,"project-a"), "- 来源窗口私有约定");
    writeDocument(memoryFile(fixture.directory), "- 全局共用约定");
    const reads: string[] = [];
    fixture.create.mockImplementation(async ({customTools}:{customTools:ToolDefinition[]}) => {
      const tools = new Map(customTools.map(tool => [tool.name, tool]));
      const messages: unknown[] = [];
      return { session: {sessionId: "bot-memory-parent", messages, prompt: async () => {
        const dispatch = tools.get("dispatch_agent");
        if (dispatch) {
          const args = {project:"blue",title:"蓝杉项目验收",instruction:"查询蓝杉项目验收约定",
            contextScope:"project",memoryScopes:["project"]};
          await dispatch.execute("order",args,undefined,undefined,{} as never);
        } else {
          const result = await tools.get("memory")!.execute("read",{action:"read"},undefined,undefined,{} as never);
          reads.push(JSON.stringify(result.content));
        }
        messages.push({role:"assistant",stopReason:"stop",content:"核对完成。"});
      } } };
    });
    await call("send",{text:"在蓝杉项目里核对本机资料，帮我查验收约定。"});
    const runs = () => readTaskRows();
    await vi.waitFor(() => expect(runs()[0]?.state).toBe("result"));
    const first = runs()[0];
    expect(first.preparedRole.memory).toEqual({scopes:["project"],parentSessionId:"bot-memory-parent",projectId:"blue"});
    await call("task-input",{taskId:first.id,runId:first.runId,version:1,text:"继续确认同一约定",action:"continue",requestId:randomUUID()});
    await vi.waitFor(() => expect(reads).toHaveLength(2));
    for (const body of reads) {
      expect(body).toContain("蓝杉的验收约定");
      expect(body).not.toMatch(/来源窗口私有约定|全局共用约定/u);
    }
    expect(runs().find((item: {runId:string}) => item.runId !== first.runId).preparedRole.memory).toEqual(first.preparedRole.memory);
  });

  it("isolates background research and delivers explicitly addressed project work", async () => {
    const question = "这周日上午在通州骑车，风大吗？";
    writeFileSync(path.join(botRoot(), "profile.json"), JSON.stringify({ thinking: "high", web: false }));
    const toolsSeen: string[][] = [];
    fixture.create.mockImplementation(async ({ customTools }: { customTools: ToolDefinition[] }) => {
      toolsSeen.push(customTools.map(tool => tool.name));
      const messages: unknown[] = [];
      return {
        session: {
          messages, sessionManager: { appendCustomEntry: vi.fn() }, subscribe: () => () => {},
          prompt: async (input: string) => {
            if (input === question) {
              const tool = customTools.find(item => item.name === "dispatch_agent")!;
              await tool.execute("research", { title: "Weather", instruction: "Check weather" }, undefined, undefined, {} as never);
            }
            if (input === "让当前会话继续检查") {
              const tool = customTools.find(item => item.name === "send_to_project_session")!;
              await tool.execute("send", { instruction: "Continue", sessionId: "old-tab" }, undefined, undefined, {} as never);
            }
            messages.push({ role: "assistant", stopReason: "stop", content: [{ type: "text", text: "Finished" }] });
          },
        },
      };
    });

    const requestId = randomUUID();
    await call("send", { text: question, requestId });
    await expect(call("send", { text: question, requestId })).resolves.toBe("accepted");
    await vi.waitFor(() => expect(toolsSeen.filter(names=>names.includes("report_to_parent"))).toHaveLength(1));
    expect(fixture.create.mock.calls[0][0].thinkingLevel).toBe("low");
    expect(fixture.create.mock.calls[1][0].thinkingLevel).toBe(fixture.globalThinking);
    expect(toolsSeen[0]).toEqual(expect.arrayContaining(["dispatch_agent", "project_session_read"]));
    expect(toolsSeen[0]).toEqual(expect.arrayContaining(["send_to_project_session","create_project_session"]));
    expect(toolsSeen[0]).not.toContain("aab");
    expect(toolsSeen[0]).toContain("web_search");
    expect(toolsSeen[0]).not.toContain("refresh_tasks");
    await vi.waitFor(() => {
      expect(toolsSeen[1]).toEqual(["web_search", "save_report", "list_skills", "read_skill", "report_to_parent"]);
      const records = readTaskRows();
      expect(records[0]).toMatchObject({ kind: "research", state: "result", result: "Finished" });
    });
    expect(sendMessage).not.toHaveBeenCalled();

    await call("send", { text: "让当前会话继续检查" });
    await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledOnce());
    expect(sendMessage.mock.calls[0]?.[2]).toBe("old-tab");
  });

  it.each([
    ["off", {off:null, minimal:null, low:"low"}, "low"],
    ["medium", {medium:null, low:"low"}, "low"],
    ["high", {}, "high"],
  ])("maps the foreground preference %s through the selected model", async (chatThinking, map, actual) => {
    writeFileSync(path.join(botRoot(),"profile.json"),JSON.stringify({chatThinking,thinking:"high"}));
    const {getActiveModel}=await import("../pi-init");
    vi.mocked(getActiveModel).mockResolvedValueOnce({reasoning:true,thinkingLevelMap:map} as Awaited<ReturnType<typeof getActiveModel>>);
    fixture.create.mockResolvedValue({session:{messages:[],prompt:async()=>{}}});
    await call("send",{text:"你好"});
    await vi.waitFor(()=>expect(fixture.create.mock.calls[0]?.[0].thinkingLevel).toBe(actual));
  });

  it("recovers a completed legacy journal before marking missing executions interrupted", async () => {
    const id = randomUUID();
    const orphan = randomUUID();
    const corrupt = randomUUID();
    const row = { kind: "research", state: "running", title: "Research", instruction: "Read" };
    writeFileSync(taskFile(), JSON.stringify([id, orphan, corrupt].map(id => ({ ...row, id }))));
    for (const fileId of [id, corrupt]) writeFileSync(path.join(path.dirname(taskFile()), `research-${fileId}.jsonl`), "test");
    fixture.open.mockImplementation((file: string) => {
      if (file.includes(corrupt)) throw new Error("Invalid journal");
      return { getBranch: () => [{ type: "message", message: { role: "assistant", stopReason: "stop", content: "Saved result" } }] };
    });
    await call("refresh-tasks");
    const rows = await call("tasks");
    expect(rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ id, state: "result", revision: 1, runId: id }),
      expect.objectContaining({ id: orphan, state: "interrupted" }),
      expect.objectContaining({ id: corrupt, state: "uncertain" }),
    ]));
    expect(await call("task-runs", id)).toMatchObject([{ result: "Saved result" }]);
    expect(fixture.create).not.toHaveBeenCalled();
  });

  it.each(["助手任务", "MintBot"])("reconciles %s receipts across retries without consuming the next user turn", async sender => {
    const id = randomUUID();
    writeFileSync(taskFile(), JSON.stringify([{ id, projectId: "project-a", sessionId: "old-tab", instruction: "Check", state: "submitted" }]));
    const history = [
      { type: "user", message: { content: `[${sender} · ${id}]\nCheck` } },
      { type: "assistant", message: { stopReason: "error", errorMessage: "retryable" } },
      { type: "user", message: { customType: "system_message", details: { kind: "summary" }, content: "Compressed" } },
    ];
    fixture.history.mockResolvedValue(history);
    busy.mockReturnValue({ busy: true });
    await call("refresh-tasks");
    expect(await call("tasks")).toMatchObject([{ state: "running" }]);
    fixture.history.mockResolvedValue([...history,
      { type: "assistant", message: { stopReason: "stop", content: "Correct result" } },
      { type: "user", message: { content: "Different job" } },
      { type: "assistant", message: { stopReason: "stop", content: "Unrelated result" } },
    ]);
    await call("refresh-tasks");
    expect(await call("task-runs", id)).toMatchObject([{ state: "result", result: "Correct result" }]);
  });

  it("keeps late completions in their own revision and rejects a stale stop or revision", async () => {
    const {prepareWorkScope}=await import("../agent-templates");
    const id = randomUUID();
    writeFileSync(taskFile(), JSON.stringify([{ id, kind: "research", preparedRole:prepareWorkScope("web-research"), state: "interrupted", instruction: "old", title: "Weather" }]));
    const pending: Array<() => void> = [];
    fixture.create.mockImplementation(async () => ({
      session: {
        messages: [{ role: "assistant", stopReason: "stop", content: "Late reply" }],
        abort: async () => {},
        prompt: (_text: string, options: { preflightResult: (value: string) => void }) => {
          options.preflightResult("started");
          return new Promise<void>(resolve => pending.push(resolve));
        },
      },
    }));
    const continueTask = (runId: string, text: string) =>
      call("task-input", {taskId:id,runId,text,version:1,action:"continue",requestId:randomUUID()});
    await continueTask(id,"today");
    await vi.waitFor(() => expect(pending).toHaveLength(1));
    const second = (await call("tasks") as Array<{ runId: string }>)[0];
    await call("stop-task",{taskId:id,runId:second.runId});
    await expect(continueTask(second.runId,"too early")).rejects.toThrow("本轮结束");
    pending[0]();
    await vi.waitFor(async () => expect((await call("task-runs", id) as {state:string}[])[0].state).toBe("stopped"));
    await continueTask(second.runId,"tomorrow");
    await vi.waitFor(() => expect(pending).toHaveLength(2));
    const third = (await call("tasks") as Array<{ runId: string }>)[0];
    await expect(call("stop-task", { taskId: id, runId: second.runId })).rejects.toThrow("版本");
    await expect(continueTask(id,"wrong")).rejects.toThrow("版次");
    await call("stop-task", { taskId: id, runId: third.runId });
    pending[1]();
    await vi.waitFor(async () => expect(await call("task-runs", id)).toMatchObject([
      { revision: 3, state: "stopped", result: undefined },
      { revision: 2, state: "stopped", result: undefined },
      { revision: 1, state: "interrupted" },
    ]));
  });

  it("reports that a published partial result has no execution left to stop", async () => {
    const id = randomUUID();
    const published = JSON.stringify([{
      id, runId:id, revision:1, kind:"work", title:"盘点项目", instruction:"只读查看工作区",
      state:"attention", intakeClosed:true, result:"已确认分支，工作区状态未知。",
      error:"已取得部分结果，仍有要求缺少证据。",
      deliveries:[{key:"terminal",kind:"incomplete",version:1,text:"已确认分支，工作区状态未知。",order:1,publishedAt:Date.now()}],
    }]);
    writeFileSync(taskFile(),published);
    await expect(call("stop-task",{taskId:id,runId:id})).rejects.toThrow("当前没有可停止的执行或待撤回的回报");
    expect(readFileSync(taskFile(),"utf8")).toBe(published);
  });

  it("honours a persisted stop after process exit and ignores inherited results without a new answer", async () => {
    const id = randomUUID();
    const child = randomUUID();
    const row = { kind: "research", title: "Research", instruction: "Read", id };
    writeFileSync(taskFile(), JSON.stringify([
      { ...row, runId: id, revision: 1, state: "stopping" },
      { ...row, runId: child, parentRunId: id, revision: 2, state: "running" },
    ]));
    for (const run of [id, child]) writeFileSync(path.join(path.dirname(taskFile()), `research-${run}.jsonl`), "fixture");
    fixture.open.mockReturnValue({ getBranch: () => [
      { type: "message", message: { role: "assistant", content: "Parent reply", stopReason: "stop" } },
      { type: "custom", customType: "mintbot-run", data: child },
    ] });
    await call("refresh-tasks");
    expect(await call("task-runs", id)).toMatchObject([
      { runId: child, state: "interrupted" }, { runId: id, state: "stopped" },
    ]);
    expect(fixture.create).not.toHaveBeenCalled();
  });

  it("does not confirm delivery to an SDK session with a different identity", async () => {
    // The real AgentService runs the handoff gate before launching the target prompt.
    const launched = vi.fn();
    sendMessage.mockImplementationOnce(async (...args) => {
      const ready = (args as unknown[])[13] as () => void;
      ready();
      launched();
      return { sessionId: "selected-by-user", chatId: "chat" };
    });
    fixture.create.mockImplementation(async ({ customTools }: { customTools: ToolDefinition[] }) => ({
      session: {
        messages: [], subscribe: () => () => {},
        prompt: async () => {
          const tool = customTools.find(item => item.name === "send_to_project_session")!;
          await tool.execute("send", { instruction: "Continue", sessionId: "old-tab" }, undefined, undefined, {} as never);
        },
      },
    }));
    await call("send", { text: "继续用当前会话处理" });
    expect(launched).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(readTaskRows()[0]).toMatchObject({ state: "failed", error: "目标普通会话未能正常恢复。" }));
  });

  it("rejects sends from a stale source even when no old-session destination was selected", async () => {
    await expect(call("send", {
      text: "Read this conversation", source: { projectId: "project-a", sessionId: "other-tab" },
    })).rejects.toThrow("来源窗口已切换");
    expect(fixture.create).not.toHaveBeenCalled();
  });

  it("serializes related research on one agent and starts unrelated research independently", async () => {
    const entered: string[] = [];
    const release = new Map<string, () => void>();
    let original = "";
    fixture.create.mockImplementation(async ({ customTools }: { customTools: ToolDefinition[] }) => {
      const dispatch = customTools.find(tool => tool.name === "dispatch_agent");
      const messages: unknown[] = [];
      return { session: {
        sessionManager: { appendCustomEntry: vi.fn() }, messages,
        prompt: async (input: string) => {
          if (dispatch) {
            const args = { title: input, instruction: input, contextScope: "public",
              ...(input === "Sunday weather" ? { reuseTaskId: original } : {}) };
            const receipt = await dispatch.execute("dispatch", args, undefined, undefined, {} as never);
            if (receipt.content[0]?.type !== "text") throw new Error("Expected a dispatch receipt");
            if (input === "Saturday weather") original = JSON.parse(receipt.content[0].text).id;
          } else {
            entered.push(input);
            await new Promise<void>(resolve => release.set(input, resolve));
          }
          messages.push({ role: "assistant", stopReason: "stop", content: input });
        },
      } };
    });
    await call("send", { text: "Saturday weather" });
    await call("send", { text: "Sunday weather" });
    await call("send", { text: "Music" });
    await vi.waitFor(() => expect(entered).toEqual(["Saturday weather", "Music"]));
    const rows = readTaskRows();
    expect(rows[0].agentId).toBe(rows[1].agentId);
    expect(rows[0].id).not.toBe(rows[1].id);
    expect(rows[2].agentId).not.toBe(rows[0].agentId);
    expect(rows[1].state).toBe("queued");
    release.get("Saturday weather")!();
    release.get("Music")!();
    await vi.waitFor(() => expect(entered).toContain("Sunday weather"));
    release.get("Sunday weather")!();
    await vi.waitFor(() => expect(readTaskRows().map((row: { state: string }) => row.state)).toEqual(["result", "result", "result"]));
  });

  it("restores a public research journal after a window change and isolates an independent verification", async () => {
    const {prepareWorkScope}=await import("../agent-templates");
    const oldPublic = randomUUID(), oldPrivate = randomUUID();
    const rows = [oldPublic, oldPrivate].map(id => ({
      id, runId: id, agentId: id, projectId: "other-project", kind: "research", preparedRole:prepareWorkScope("web-research"), revision: 1,
      researchScope: id === oldPublic ? "public" : "project", title: id === oldPublic ? "通州天气" : "项目设计",
      instruction: "old investigation", result: "earlier answer", state: "result",
    }));
    writeFileSync(taskFile(), JSON.stringify(rows));
    const publicFile = path.join(path.dirname(taskFile()), `research-${oldPublic}.jsonl`);
    writeFileSync(publicFile, "fixture");
    fixture.open.mockReturnValue({ getBranch: () => [], appendCustomEntry: vi.fn() });
    fixture.create.mockImplementation(async ({ customTools }: { customTools: ToolDefinition[] }) => {
      const tool = customTools.find(t => t.name === "dispatch_agent");
      const messages: unknown[] = [];
      return { session: { messages, sessionManager: { appendCustomEntry: vi.fn() }, prompt: async (text: string) => {
        if (tool) {
          const args = { title: "周日风况", instruction: text, contextScope: "public" };
          if (!text.includes("独立")) {
            const append = customTools.find(t => t.name === "update_task")!;
            const closed = await append.execute("append", { taskId: oldPublic, action: "note", text }, undefined, undefined, {} as never);
            const status = closed.content[0];
            expect(status.type === "text" && JSON.parse(status.text)).toMatchObject({ status: "intake_closed", received: false });
            await expect(tool.execute("invalid", { ...args, reuseTaskId: oldPrivate }, undefined, undefined, {} as never)).rejects.toThrow("可用范围");
          }
          await tool.execute("continue", { ...args, ...(text.includes("独立") ? {} : { reuseTaskId: oldPublic }) }, undefined, undefined, {} as never);
        }
        messages.push({ role: "assistant", stopReason: "stop", content: "fixture result" });
      } } };
    });
    await call("send", { text: "接着查周日上午的风况。新建会话的事晚点说。" });
    await call("send", { text: "用另一份原始资料独立核对" });
    await vi.waitFor(() => {
      const recorded = readTaskRows();
      expect(recorded).toHaveLength(4);
      expect(recorded[2]).toMatchObject({ agentId: oldPublic, state: "result" });
      expect(recorded[2].projectId).toBeUndefined();
      expect(recorded[3]).toMatchObject({ agentId: recorded[3].id, state: "result" });
      expect(recorded[3].agentId).not.toEqual(oldPublic);
    });
    expect(fixture.open.mock.calls.some(([file]) => file === publicFile)).toBe(true);
  });

  it("recovers just the requested turn of a reused agent and returns only final text in the Bot window", async () => {
    const id = randomUUID(), next = randomUUID();
    writeFileSync(taskFile(), JSON.stringify([{ id, agentId: id, kind: "research", state: "running" }]));
    const botDir = path.dirname(taskFile());
    writeFileSync(path.join(botDir, `research-${id}.jsonl`), "fixture");
    const answer = (text: string, stopReason: AssistantMessage["stopReason"] = "stop") => ({ type: "message",
      message: fauxAssistantMessage([{ type: "thinking", thinking: "private" }, { type: "text", text }], { stopReason }) });
    const journal = createTestJournal();
    for (const entry of [answer("process", "toolUse"), answer("partial", "aborted"), answer("conclusion")]) journal.appendMessage(entry.message);
    fixture.open.mockImplementation(() => ({ getBranch: () => [{ type: "custom", customType: "mintbot-run", data: id }, answer("first result"),
         { type: "custom", customType: "mintbot-run", data: next }, answer("different task")] }));
    await call("refresh-tasks");
    expect(await call("task-runs", id)).toMatchObject([{ result: "first result" }]);
    expect(await call("view")).toMatchObject({ messages: [{ role: "assistant", text: "conclusion" }] });
  });
}
