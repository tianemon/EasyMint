import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import { expect, it } from "vitest";
import { transferMiBoIn, transferMiBoOut } from "./mibo-transfer";
import { botChildSessionFile, botConfiguration, botSessionFile, botTaskFile } from "./mintbot-generation";
import { MintBotHandoff } from "./mintbot-handoff";
import { MintBotInputs } from "./mintbot-inputs";
import { MintBotTodos } from "./mintbot-todos";
import { PaperStore } from "./paper/store";
import { DialogueStore } from "./mibo-agents/store";

it("hands off the UUID conversation and its records without importing obsolete layouts", () => {
  const home = mkdtempSync(path.join(tmpdir(), "em-mibo-transfer-"));
  const source = path.join(home, "source"), destination = path.join(home, "destination"), bundle = path.join(home, "bundle");
  const bot = path.join(source, "mintbot"), generation = randomUUID();
  const requestId = randomUUID(), task = randomUUID();
  const question = "需要在目标机继续的对话";
  const response = "已核对，可在新主机继续。";
  function journal(file: string) {
    const session = SessionManager.create(bot, path.dirname(file));
    session.setSessionFile(file);
    session.appendMessage({ role: "user", content: question, timestamp: Date.now() });
    session.appendMessage(fauxAssistantMessage(response));
  }
  function addOldFiles(root: string) {
    writeFileSync(path.join(root, "conversation.jsonl"), "obsolete transcript");
    writeFileSync(path.join(root, "tasks.json"), "obsolete task list");
    const subagents = path.join(path.dirname(botTaskFile(root, generation)), "subagents");
    mkdirSync(subagents, { recursive: true });
    writeFileSync(path.join(subagents, `research-${task}.jsonl`), "obsolete worker");
    mkdirSync(path.join(root, "conversations"), { recursive: true });
  }
  try {
    mkdirSync(bot, { recursive: true });
    mkdirSync(destination);
    writeFileSync(path.join(bot, "control.json"), JSON.stringify({ enabled: true, generation }));
    journal(botSessionFile(bot, generation));
    const worker = botChildSessionFile(bot, generation, "research", task);
    journal(worker);
    const inputs = new MintBotInputs(bot, generation);
    inputs.accept({ id: requestId, text: question, files: [] });
    expect(inputs.claimNext()?.id).toBe(requestId);
    inputs.finish(requestId, "done");
    const ledger = new MintBotHandoff(botTaskFile(bot, generation), () => {});
    ledger.record({
      id: task, runId: task, revision: 1, kind: "research", title: "测试回报", instruction: question, state: "running",
    });
    ledger.transition({ runId: task, state: "result", result: response }, 1);
    writeFileSync(path.join(bot,"preferences.json"),"persona fixture");
    mkdirSync(path.join(bot,"characters","teacher"),{recursive:true});
    writeFileSync(path.join(bot,"characters","teacher","GROWTH.md"),"teacher notes");
    addOldFiles(bot);

    const savedTodo=new MintBotTodos(bot).mutate({action:"create",text:"迁移后继续核对项目"});
    const library=new PaperStore(bot);
    const cover={id:randomUUID(),name:"cover.png",mime:"image/png",size:3};
    library.putAsset(cover,0,"YWJj");
    library.save({id:randomUUID(),base:0,op:randomUUID(),doc:{kind:"book",title:"我的周末",color:"#abcdef"}});
    library.save({id:randomUUID(),base:0,op:randomUUID(),doc:{kind:"note",title:"散步",
      body:{type:"doc",content:[{type:"image",attrs:{assetId:cover.id,mime:cover.mime,name:cover.name,size:3}}]}}});
    const rooms=new DialogueStore(bot,generation);
    const actor={sessionId:generation,requestId,settings:{}};
    const peer=rooms.create("register",actor,"旅行",{},"整理照片");
    rooms.setModule("fixture",false);
    journal(rooms.journal(peer.sessionId));
    const before=library.pull(0);
    const exported = transferMiBoOut(source, bundle);
    const packagedBot = path.join(bundle, "mintbot");
    expect(existsSync(path.join(packagedBot, "conversation.jsonl"))).toBe(false);
    expect(existsSync(path.join(packagedBot, "tasks.json"))).toBe(false);
    expect(existsSync(path.join(packagedBot, "conversations"))).toBe(false);
    expect(existsSync(path.join(path.dirname(botTaskFile(packagedBot, generation)), "subagents"))).toBe(false);
    addOldFiles(packagedBot);
    expect(transferMiBoIn(destination, bundle).id).toBe(exported.id);

    const imported = path.join(destination, "mintbot");
    expect(readFileSync(path.join(imported,"characters","teacher","GROWTH.md"),"utf8")).toBe("teacher notes");
    expect(readFileSync(path.join(imported,"preferences.json"),"utf8")).toBe("persona fixture");
    expect(botConfiguration(imported)).toEqual({ enabled: true, generation });
    const resumed=new DialogueStore(imported,generation);
    expect(resumed.peer(peer.sessionId)).toEqual(peer);
    expect(resumed.moduleEnabled("fixture")).toBe(false);
    expect(JSON.stringify(SessionManager.open(resumed.journal(peer.sessionId)).getBranch())).toContain(response);
    expect(new MintBotTodos(imported).list()).toEqual([savedTodo]);
    expect(new PaperStore(imported).pull(0)).toEqual(before);
    expect(new PaperStore(imported).getAsset(cover.id,0)).toEqual({asset:cover,data:"YWJj"});
    const branch = SessionManager.open(botSessionFile(imported, generation)).getBranch();
    expect(JSON.stringify(branch)).toContain(response);
    expect(new MintBotInputs(imported, generation).originalRequest(requestId)?.text).toBe(question);
    expect(new MintBotHandoff(botTaskFile(imported, generation), () => {}).all()).toMatchObject([{ id: task, state: "result", result: response }]);
    expect(readFileSync(botChildSessionFile(imported, generation, "research", task), "utf8")).toBe(readFileSync(worker, "utf8"));
    expect(existsSync(path.join(imported, "conversation.jsonl"))).toBe(false);
    expect(existsSync(path.join(imported, "tasks.json"))).toBe(false);
    expect(existsSync(path.join(imported, "conversations"))).toBe(false);
    expect(existsSync(path.join(path.dirname(botTaskFile(imported, generation)), "subagents"))).toBe(false);
    expect(readFileSync(path.join(bot, "conversation.jsonl"), "utf8")).toBe("obsolete transcript");
  } finally { rmSync(home, { recursive: true, force: true }); }
});
