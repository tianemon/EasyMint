import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { ModelRuntime, SessionManager } from "@earendil-works/pi-coding-agent";
import { getCurrentSystemMessage, getCurrentTools, getSystemMessageText } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import type { BotHost } from "./mintbot-lifecycle";
import { MintBotHandoff } from "./mintbot-handoff";
import type { MintBotRoleSnapshot, MintBotView } from "../../shared/mintbot";
import { MemoryService } from "./memory/service";

const fixture = vi.hoisted(() => ({
  model: undefined as ReturnType<ReturnType<typeof fauxProvider>["getModel"]>,
  models: undefined as ModelRuntime | undefined,
  handlers: new Map<string, (event: { sender: unknown; senderFrame: unknown }, ...args: unknown[]) => unknown>(),
  pause: undefined as undefined | ((retire: boolean) => Promise<void>),
}));

vi.mock("electron", async () => {
  const { EventEmitter: Emitter } = await import("node:events");
  class TestWindow extends Emitter {
    id = 2;
    webContents = Object.assign(new Emitter(), {
      id: 2, isDestroyed: () => false, send: () => {}, setWindowOpenHandler: () => {},
    });
    isDestroyed = () => false;
    loadURL = async () => {};
    show = () => {};
    removeMenu = () => {};
    destroy = () => {};
    static getAllWindows = () => [];
    static fromWebContents = (sender: { owner?: unknown }) => sender.owner;
  }
  return { app: { once: () => {}, removeListener: () => {}, isPackaged: false }, BrowserWindow: TestWindow, dialog: {}, shell: {} };
});

vi.mock("./mintbot-lifecycle", () => ({
  registerBotHost(base: string, create: (host: BotHost) => { pause(retire: boolean): Promise<void> }) {
    const host = {
      base, generation: "initial", cycle: () => 0, active: () => true, registerBotWindow: () => {},
      handle(name: string, fn: (event: {sender: unknown;senderFrame: unknown}, ...args: unknown[]) => unknown) {
        fixture.handlers.set(name, fn);
      },
    } as unknown as BotHost;
    fixture.pause = create(host).pause;
  },
}));
vi.mock("./pi-init", () => ({ getActiveModel: async () => fixture.model, getModelRuntime: async () => fixture.models }));
vi.mock("./window-manager", () => ({ getWindowProjectId: () => undefined }));
vi.mock("./builtin-mcp", () => ({ createWebTools: async () => [] }));
vi.mock("./ipc-broadcast", () => ({ broadcast: () => {} }));

function gate() {
  let release!: () => void;
  const ready = new Promise<void>(resolve => { release = resolve; });
  return { ready, release };
}

it("uses saved role edits on the next turn of the same chat and exposes the direct private memory writer", async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), "mibo-role-host-"));
  vi.stubEnv("EASYMINT_HOME", home);
  vi.stubEnv("PI_CODING_AGENT_DIR", path.join(home, "runtime"));
  const { registerMintBot } = await import("./mintbot-service");
  const store = { getSettings: () => ({ memory: { enabled: true, background: false } }), getProjects: () => [],
    getDataDir: () => home } as unknown as Parameters<typeof registerMintBot>[0];
  const memory = new MemoryService(store, { busy: () => false, getBackend: async () => { throw new Error("Unexpected model request"); } });
  try {
    await memory.initialize();
    const runtime = await ModelRuntime.create({ modelsPath: null, authPath: path.join(home, "auth.json"), allowModelNetwork: false });
    const faux = fauxProvider({ provider: "mibo-role-fixture", models: [{ id: "local", contextWindow: 64000, maxTokens: 800 }], tokensPerSecond: 0 });
    runtime.registerNativeProvider(faux.provider);
    await runtime.refresh({ allowNetwork: false });
    fixture.models = runtime;
    fixture.model = faux.getModel();
    registerMintBot(store, {} as Parameters<typeof registerMintBot>[1], { list: () => [], get: () => undefined } as unknown as Parameters<typeof registerMintBot>[2],
      { memory } as Parameters<typeof registerMintBot>[3], "http://localhost:5173", "/preload");
    const owner = Object.assign(new EventEmitter(), { id: 1, webContents: Object.assign(new EventEmitter(), { isDestroyed: () => false }) });
    const frame = {};
    const ipc = (name: string, ...args: unknown[]) => fixture.handlers.get("mintbot:" + name)!({ sender: { id: 2, owner, mainFrame: frame }, senderFrame: frame }, ...args);
    const view = async () => await ipc("view", 10) as MintBotView;
    const save = async (personality: string, rules: string) => {
      const { revision } = await ipc("role-settings") as MintBotRoleSnapshot;
      await ipc("save-role-settings", { role: { personality, rules }, revision });
    };
    const send = async (text: string, reply: string) => {
      const { generation, sequence } = await view();
      expect(await ipc("send", { text, boundary: { generation, sequence } })).toBe("accepted");
      await vi.waitFor(async () => expect((await view()).messages.some(message => message.text === reply)).toBe(true));
    };
    const prompts: string[] = [];
    const quote = "请记住：我喜欢图注带日期。";
    faux.setResponses([context => {
      prompts.push(getSystemMessageText(getCurrentSystemMessage(context.messages)!));
      expect(getCurrentTools(context.messages).map(tool => tool.name)).toEqual(expect.arrayContaining(["memory", "write_memory"]));
      return fauxAssistantMessage(fauxToolCall("write_memory", { text: "图注带日期。", quote }, { id: "write-fixture" }), { stopReason: "toolUse" });
    }, () => fauxAssistantMessage("第一轮已写入"), context => {
      prompts.push(getSystemMessageText(getCurrentSystemMessage(context.messages)!));
      expect(JSON.stringify(context.messages)).toContain("第一轮已写入");
      return fauxAssistantMessage("第二轮完成");
    }]);
    await ipc("open", undefined);
    await save("ROLE_FIRST", "RULE_FIRST");
    await send(quote, "第一轮已写入");
    expect(memory.readDocument("bot").content).toContain("图注带日期。");
    expect(memory.readDocument("global").content).not.toContain("图注带日期。");
    await save("ROLE_SECOND", "");
    await send("我们继续。", "第二轮完成");
    expect(prompts[0]).toContain("ROLE_FIRST");
    expect(prompts[0]).toContain("RULE_FIRST");
    expect(prompts[1]).toContain("ROLE_SECOND");
    expect(prompts[1]).not.toMatch(/ROLE_FIRST|RULE_FIRST/u);
  } finally {
    await fixture.pause?.(true);
    fixture.handlers.clear();
    await memory.close();
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
});

it("durably accepts real foreground work while Pi waits for a late summary and starts it only after release", async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), "mintbot-compaction-host-"));
  vi.stubEnv("EASYMINT_HOME", home);
  vi.stubEnv("PI_CODING_AGENT_DIR", path.join(home,"runtime"));
  const directory = path.join(home, "mintbot");
  mkdirSync(directory);
  const file = path.join(directory,"conversation.jsonl");
  const summaryStarted = gate(), lateSummary = gate();
  try {
    const runtime = await ModelRuntime.create({modelsPath:null,authPath:path.join(home,"auth.json"),allowModelNetwork:false});
    const faux = fauxProvider({provider:"mintbot-host-fixture",models:[{id:"local",contextWindow:16000,maxTokens:800}],tokensPerSecond:0});
    runtime.registerNativeProvider(faux.provider);
    await runtime.refresh({allowNetwork:false});
    fixture.models = runtime;
    fixture.model = faux.getModel();
    const manager = SessionManager.create(directory,directory);
    manager.setSessionFile(file);
    for (let index = 0; index < 55; index++) {
      const requestId = randomUUID();
      manager.appendCustomEntry("mintbot-input",requestId);
      manager.appendMessage({role:"user",content:"fixture past question " + index,timestamp:Date.now()});
      manager.appendMessage(fauxAssistantMessage("fixture past answer " + index));
      manager.appendCustomEntry("mintbot-input-end",requestId);
    }
    const leaf = [...manager.buildSessionProjection().entries].reverse().find(entry => entry.messages.length > 0)?.sourceEntry.id;
    manager.appendCustomEntry("mintbot-budget",{model:fixture.model!.provider+"/"+fixture.model!.id,window:16000,projectedLeaf:leaf,tokens:14000});
    let summarySignal: AbortSignal | undefined, foregroundRequest = "";
    faux.setResponses([async (_context, options) => {
      summarySignal = options?.signal;
      summaryStarted.release();
      await lateSummary.ready;
      return fauxAssistantMessage("LATE_SUMMARY_MUST_NOT_COMMIT");
    }, context => {
      foregroundRequest = JSON.stringify(context.messages);
      return fauxAssistantMessage("FOREGROUND_AFTER_WRITER_RELEASE");
    }]);
    vi.useFakeTimers();
    const {registerMintBot} = await import("./mintbot-service");
    const store = {getSettings:()=>({}),getProjects:()=>[]} as unknown as Parameters<typeof registerMintBot>[0];
    registerMintBot(store, {} as Parameters<typeof registerMintBot>[1], {list:()=>[],get:()=>undefined} as unknown as Parameters<typeof registerMintBot>[2],
      {} as Parameters<typeof registerMintBot>[3],"http://localhost:5173","/preload");
    const owner = Object.assign(new EventEmitter(),{id:1,webContents:Object.assign(new EventEmitter(),{isDestroyed:()=>false})});
    const frame = {};
    const ipc = (name: string, ...args: unknown[]) => fixture.handlers.get("mintbot:"+name)!({sender:{id:2,owner,mainFrame:frame},senderFrame:frame}, ...args);
    await ipc("open",undefined);
    await vi.advanceTimersByTimeAsync(180_000);
    await summaryStarted.ready;
    const ledger = new MintBotHandoff(path.join(directory,"tasks.json"),()=>{});
    const report = (body:string) => {
      const id = randomUUID();
      ledger.record({id,runId:id,agentId:id,revision:1,kind:"research",researchScope:"public",state:"running",title:"测试报告",instruction:"查资料"});
      ledger.transition({runId:id,state:"result",result:body},1);
    };
    report("FIRST_VISIBLE_REPORT");
    await ipc("refresh-tasks");
    await vi.waitFor(() => expect(ledger.notices().length).toBe(1));
    const visible = await ipc("view",5) as MintBotView;
    expect(visible.messages.filter(message=>message.text==="FIRST_VISIBLE_REPORT")).toHaveLength(1);
    const user = "第一份报告请给我第二点";
    expect(await ipc("send",{text:user,boundary:{generation:visible.generation,sequence:visible.sequence}})).toBe("accepted");
    expect(summarySignal?.aborted).toBe(true);
    expect(faux.state.callCount).toBe(1);
    report("LATER_REPORT_AFTER_ACCEPTANCE");
    await ipc("refresh-tasks");
    const queued = await ipc("view",5) as MintBotView;
    expect(queued.messages.some(message => message.text === user)).toBe(true);
    expect(queued.busy).toBe(true);
    expect(queued.turnId).toBeUndefined();
    lateSummary.release();
    await vi.waitFor(() => expect(faux.state.callCount).toBe(2));
    await vi.waitFor(async () => {
      const view = await ipc("view",5) as MintBotView;
      expect(view.messages.some(message => message.text === "FOREGROUND_AFTER_WRITER_RELEASE")).toBe(true);
      expect(view.messages.filter(message=>message.text==="LATER_REPORT_AFTER_ACCEPTANCE")).toHaveLength(1);
    });
    expect(foregroundRequest.match(/FIRST_VISIBLE_REPORT/gu)).toHaveLength(1);
    expect(foregroundRequest.indexOf("FIRST_VISIBLE_REPORT")).toBeLessThan(foregroundRequest.indexOf(user));
    expect(foregroundRequest).not.toMatch(/LATE_SUMMARY_MUST_NOT_COMMIT|LATER_REPORT_AFTER_ACCEPTANCE/u);
    expect(faux.state.callCount).toBe(2);
    expect(SessionManager.open(file,directory).getBranch().some(entry => entry.type === "compaction")).toBe(false);
  } finally {
    lateSummary.release();
    await fixture.pause?.(true);
    fixture.handlers.clear();
    vi.useRealTimers();
    vi.unstubAllEnvs();
    rmSync(home,{recursive:true,force:true});
  }
});
