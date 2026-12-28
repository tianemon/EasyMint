import { SessionManager } from "@earendil-works/pi-coding-agent";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NativeConfig } from "./native-config";
import { Store } from "./store";
import { atomicWrite, encode } from "./native-config-storage";
vi.mock("electron", () => ({ app: { isPackaged: false, getPath: () => os.tmpdir() } }));
const roots: string[] = [];
// Pi may still be settling its credential store when an import finishes.
// Retire only the runtimes created by this fixture before removing its directories.
const runtimes = new Set<Awaited<ReturnType<NativeConfig["refresh"]>>>();
beforeEach(() => {
  const refresh = NativeConfig.prototype.refresh;
  const tracker = vi.spyOn(NativeConfig.prototype, "refresh").mockImplementation(async function (this: NativeConfig) {
    const runtime = await refresh.call(this);
    runtimes.add(runtime);
    return runtime;
  });
  return () => { tracker.mockRestore(); };
});
afterEach(async () => {
  try { await Promise.all([...runtimes].map(runtime => runtime.dispose())); }
  finally {
    runtimes.clear();
    for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
});
const read = (file: string) => JSON.parse(fs.readFileSync(file, "utf8"));
describe("pi import", () => {
  it("detects and imports MCP-only configurations without changing pi; converts Pi semantics and preserves disabled servers", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "em-pi-mcp-")); roots.push(root);
    const source = path.join(root, "pi", "agent");
    const repo = await NativeConfig.create(new Store(path.join(root, "em")));
    const mcp = { mcpServers: {
      echo: { command: "node", args: ["echo.js"], cwd: "/tmp", env: { TOKEN: "${TEST_TOKEN}" }, enabled: false, timeout: 120, exposure: "codemode-deferred", toolExposure: { "read*": "direct" } },
      remote: { type: "streamable-http", url: "https://example.com/mcp", oauth: { callbackPort: 12345 }, timeout: 90, protocol: "2026-07-28" },
      bearer: { url: "https://example.com/bearer", headers: { Authorization: "Bearer test" } },
    } };
    const original = encode(mcp);
    atomicWrite(path.join(source, "mcp.json"), original);
    expect(await repo.importPi(source, false, true)).toMatchObject({ found: true });
    expect(await repo.importPi(source)).toMatchObject({ found: true, mcpServers: 3, mcpOAuth: true, skippedMcpServers: [] });
    const target = path.join(repo.storage.agentDir, "mcp.json");
    expect(fs.existsSync(target)).toBe(false);
    const imported = await repo.importPi(source, true);
    expect(imported.backup).toBeTruthy();
    expect(read(target).mcpServers.echo).toMatchObject({ type: "stdio", command: "node", requestTimeoutSeconds: 120, exposure: "codemode", cwd: "/tmp", toolExposure: { "read*": "direct" } });
    expect(read(target).mcpServers.echo.timeout).toBeUndefined();
    expect(read(target).mcpServers.remote).toMatchObject({ type: "http", oauth: true, callbackPort: 12345, requestTimeoutSeconds: 90, protocol: "2026-07-28" });
    expect(read(target).mcpServers.bearer.oauth).toBe(false);
    expect(read(repo.files.em).mcp.hidden).toContain("echo");
    expect(fs.readFileSync(path.join(source, "mcp.json"), "utf8")).toBe(original);
    expect(await repo.importPi(source, true)).toMatchObject({ mcpServers: 0, conflicts: 0 });
  });

  it("merges MCP alongside providers using the existing target path and keeps colliding definitions and target metadata", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "em-pi-mcp-merge-")); roots.push(root);
    const source = path.join(root, "pi", "agent"); const home = path.join(root, "em");
    const repo = await NativeConfig.create(new Store(home));
    const targetMcp = path.join(repo.storage.agentDir, "mcp.json");
    atomicWrite(targetMcp, encode({ autoEnableCodemode: false, mcpServers: { existing: { type: "stdio", command: "keep" }, "foo-bar": { type: "stdio", command: "keep-namespace" } } }));
    atomicWrite(path.join(source, "auth.json"), encode({ deepseek: { type: "api_key", key: "test" } }));
    atomicWrite(path.join(source, "mcp.json"), encode({ mcpServers: { existing: { command: "replace" }, foo_bar: { command: "collision" }, added: { command: "new" } } }));
    const result = await repo.importPi(source, true);
    expect(result).toMatchObject({ providers: 1, mcpServers: 1, conflicts: 2 });
    expect(read(targetMcp)).toEqual({ autoEnableCodemode: false, mcpServers: { existing: { type: "stdio", command: "keep" }, "foo-bar": { type: "stdio", command: "keep-namespace" }, added: { type: "stdio", command: "new" } } });
    expect(read(path.join(result.backup!, "agent", "mcp.json")).mcpServers.existing.command).toBe("keep");
  });

  it("reports unsupported or invalid MCP definitions without importing credentials or silently weakening authentication", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "em-pi-mcp-skip-")); roots.push(root);
    const source = path.join(root, "pi", "agent");
    const repo = await NativeConfig.create(new Store(path.join(root, "em")));
    atomicWrite(path.join(source, "mcp.json"), encode({ autoEnableCodemode: false, mcpServers: {
      provider_auth: { url: "https://example.com/mcp", auth: { provider: "openai" } },
      oauth_client: { url: "https://example.com/oauth", oauth: { clientId: "registered-client" } },
      invalid: { command: "node", args: "invalid" },
      secret_command: { url: "https://example.com/secret", headers: { Authorization: "!secret-command" } },
    } }));
    atomicWrite(path.join(source, "mcp-auth.json"), encode({ secret: "do-not-copy" }));
    const result = await repo.importPi(source, true);
    expect(result).toMatchObject({ found: true, mcpServers: 0, skippedSettings: ["mcp.autoEnableCodemode"] });
    expect(result.skippedMcpServers).toHaveLength(4);
    expect(result.skippedMcpServers.join("\n")).toContain("provider_auth");
    expect(result.skippedMcpServers.join("\n")).not.toContain("registered-client");
    expect(result.skippedMcpServers.join("\n")).not.toContain("!secret-command");
    expect(fs.existsSync(path.join(repo.storage.agentDir, "mcp.json"))).toBe(false);
    expect(fs.existsSync(path.join(repo.storage.agentDir, "mcp-auth.json"))).toBe(false);
  });
  it("previews without writing, imports once, keeps conflicts and transcripts, and seeds session model state", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "em-pi-import-")); roots.push(root);
    const source = path.join(root, "pi", "agent"); const target = path.join(root, "em");
    const store = new Store(target); const repo = await NativeConfig.create(store);
    const native = { providers: { local: { api: "openai-completions", baseUrl: "http://localhost:1234/v1", models: [{ id: "m", name: "M", contextWindow: 30000, maxTokens: 4000 }] } } };
    atomicWrite(path.join(source, "models.json"), encode(native));
    atomicWrite(path.join(source, "auth.json"), encode({ local: { type: "api_key", key: "source-test" } }));
    atomicWrite(path.join(source, "settings.json"), encode({ defaultProvider: "local", defaultModel: "m", defaultThinkingLevel: "high", extensions: ["./do-not-load.js"], sessionDir: "/do-not-use" }));
    const cwd = path.join(root, "project");
    const transcript = [
      { type: "session", version: 3, id: "session-one", cwd, timestamp: new Date().toISOString() },
      { type: "model_change", id: "a", parentId: null, provider: "local", modelId: "m", timestamp: new Date().toISOString() },
      { type: "thinking_level_change", id: "b", parentId: "a", thinkingLevel: "low", timestamp: new Date().toISOString() },
      { type: "session_info", id: "c", parentId: "b", name: "Imported", timestamp: new Date().toISOString() },
    ].map(x => JSON.stringify(x)).join("\n") + "\n";
    const relative = path.join(path.basename(SessionManager.create(cwd).getSessionDir()), "session-one.jsonl");
    atomicWrite(path.join(source, "sessions", relative), transcript);
    const preview = await repo.importPi(source);
    expect(preview).toMatchObject({ providers: 1, sessions: 1, projects: 1, providerConflictSessions: 0, skippedSettings: ["extensions", "sessionDir"] });
    expect(fs.existsSync(repo.files.models)).toBe(false);
    expect(fs.existsSync(path.join(target, "agent", "sessions"))).toBe(false);
    await repo.importPi(source, true);
    expect(read(repo.files.settings)).toEqual({ defaultProvider: "local", defaultModel: "m", defaultThinkingLevel: "high" });
    expect(read(path.join(target, "session-cache", "session-one.json"))).toMatchObject({ provider: "local", model: "m", thinkingLevel: "low" });
    expect(fs.readFileSync(path.join(target, "agent", "sessions", relative), "utf8")).toBe(transcript);
    expect(fs.readFileSync(path.join(source, "sessions", relative), "utf8")).toBe(transcript);
    const again = await repo.importPi(source, true);
    expect(again).toMatchObject({ providers: 0, sessions: 0, projects: 0, conflicts: 0, duplicates: 1 });
    expect(read(repo.files.auth).local.key).toBe("source-test");
    expect(read(path.join(target, "projects.json")).projects).toHaveLength(1);
  }, 60000);

  it("skips sessions whose provider ID collides with an existing provider", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "em-pi-import-conflict-")); roots.push(root);
    const source = path.join(root, "pi", "agent"); const target = path.join(root, "em");
    const local = { id: "local", presetId: "custom", name: "EM Local", apiKey: "em-key", model: "m", models: ["m"], createdAt: 1,
      baseUrl: "http://em.example/v1", apiType: "openai-completions",
      extraModels: [{ id: "m", name: "M", contextWindow: 30000, maxTokens: 4000 }] };
    const store = new Store(target);
    const repo = await NativeConfig.create(store);
    // 用现行 API 写入既有供应商（不再依赖旧配置迁移）
    await repo.saveProviders({ ...repo.view().apiProviders, current: "local", configs: { local } } as never);
    atomicWrite(path.join(source, "models.json"), encode({ providers: { local: {
      api: "openai-completions", baseUrl: "http://pi.example/v1",
      models: [{ id: "m", name: "M", contextWindow: 30000, maxTokens: 4000 }],
    } } }));
    atomicWrite(path.join(source, "auth.json"), encode({ local: { type: "api_key", key: "pi-key" } }));
    const cwd = path.join(root, "project");
    const transcript = [
      { type: "session", version: 3, id: "conflicted-session", cwd, timestamp: new Date().toISOString() },
      { type: "model_change", id: "a", parentId: null, provider: "local", modelId: "m", timestamp: new Date().toISOString() },
    ].map(x => JSON.stringify(x)).join("\n") + "\n";
    atomicWrite(path.join(source, "sessions", "--project--", "conflicted-session.jsonl"), transcript);
    const result = await repo.importPi(source, true);
    expect(result).toMatchObject({ providers: 0, sessions: 0, providerConflictSessions: 1 });
    expect(read(repo.files.models).providers.local.baseUrl).toBe("http://em.example/v1");
    expect(fs.existsSync(path.join(target, "agent", "sessions", "--project--", "conflicted-session.jsonl"))).toBe(false);
  }, 60000);

  it("deduplicates against existing sessions and never overwrites corrupt targets", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "em-pi-import-idx-")); roots.push(root);
    const source = path.join(root, "pi", "agent"); const target = path.join(root, "em");
    const store = new Store(target); const repo = await NativeConfig.create(store);
    const cwd = path.join(root, "project");
    const dirName = path.basename(SessionManager.create(cwd).getSessionDir());
    const transcript = [
      { type: "session", version: 3, id: "dup-one", cwd, timestamp: new Date().toISOString() },
      { type: "model_change", id: "a", parentId: null, provider: "local", modelId: "m", timestamp: new Date().toISOString() },
    ].map(x => JSON.stringify(x)).join("\n") + "\n";
    // EM 已有一份同 id 同内容的会话
    atomicWrite(path.join(target, "agent", "sessions", dirName, "dup-one.jsonl"), transcript);
    // 目标落点放一个损坏文件：另一个源会话会落到同一路径（不进索引 → 回读全文兜底比对）
    atomicWrite(path.join(target, "agent", "sessions", dirName, "dup-two.jsonl"), "not-jsonl");
    const second = [
      { type: "session", version: 3, id: "dup-two", cwd, timestamp: new Date().toISOString() },
      { type: "model_change", id: "a", parentId: null, provider: "local", modelId: "m", timestamp: new Date().toISOString() },
    ].map(x => JSON.stringify(x)).join("\n") + "\n";
    atomicWrite(path.join(source, "sessions", dirName, "dup-one.jsonl"), transcript);
    atomicWrite(path.join(source, "sessions", dirName, "dup-two.jsonl"), second);
    const result = await repo.importPi(source, true);
    // 同 id 同内容 → duplicate；落点被损坏文件占住（内容不同）→ conflict，均不导入
    expect(result).toMatchObject({ sessions: 0, duplicates: 1, conflicts: 1 });
    expect(fs.readFileSync(path.join(target, "agent", "sessions", dirName, "dup-two.jsonl"), "utf8")).toBe("not-jsonl");
  }, 60000);

  it.each([false, true])("deduplicates IDs within one import batch (conflicting content: %s)", async (conflicting) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "em-pi-batch-")); roots.push(root);
    const source = path.join(root, "pi", "agent"); const target = path.join(root, "em");
    const repo = await NativeConfig.create(new Store(target));
    const transcript = (level: string) => [
      { type: "session", version: 3, id: "same-id", cwd: root, timestamp: "2026-09-22T00:00:00Z" },
      { type: "thinking_level_change", id: "a", parentId: null, thinkingLevel: level, timestamp: "2026-09-22T00:00:00Z" },
    ].map(x => JSON.stringify(x)).join("\n") + "\n";
    const first = transcript("low");
    const second = conflicting ? transcript("high") : first;
    atomicWrite(path.join(source, "sessions", "--project--", "a.jsonl"), first);
    atomicWrite(path.join(source, "sessions", "--project--", "b.jsonl"), second);
    const expected = { sessions: 1, duplicates: conflicting ? 0 : 1, conflicts: conflicting ? 1 : 0 };

    expect(await repo.importPi(source)).toMatchObject(expected);
    expect(fs.existsSync(path.join(target, "agent", "sessions"))).toBe(false);
    expect(await repo.importPi(source, true)).toMatchObject(expected);
    const {SessionManager} = await import("@earendil-works/pi-coding-agent");
    const expectedDir = path.basename(SessionManager.create(root).getSessionDir());
    expect(fs.readFileSync(path.join(target, "agent", "sessions", expectedDir, "a.jsonl"), "utf8")).toBe(first);
    expect(fs.existsSync(path.join(target, "agent", "sessions", expectedDir, "b.jsonl"))).toBe(false);
    expect(read(path.join(target, "session-cache", "same-id.json")).thinkingLevel).toBe("low");
    expect(fs.readFileSync(path.join(source, "sessions", "--project--", "b.jsonl"), "utf8")).toBe(second);
  }, 60000);

  it("probe reports existence without reading session contents", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "em-pi-probe-")); roots.push(root);
    const source = path.join(root, "pi", "agent"); const target = path.join(root, "em");
    const store = new Store(target); const repo = await NativeConfig.create(store);
    expect((await repo.importPi(source, false, true)).found).toBe(false);
    atomicWrite(path.join(source, "sessions", "--x--", "s.jsonl"), "garbage-not-json");
    const probe = await repo.importPi(source, false, true);
    expect(probe).toMatchObject({ found: true, providers: 0, sessions: 0 });
  });
});

describe("reviewed Pi imports",()=>{
 async function fixture(){
   const root=fs.mkdtempSync(path.join(os.tmpdir(),"em-pi-review-"));roots.push(root);
   const source=path.join(root,"pi","agent"),home=path.join(root,"home"),cwd=path.join(root,"project");
   fs.mkdirSync(cwd);
   const repo=await NativeConfig.create(new Store(home));
   const put=(file:string,data:unknown)=>atomicWrite(path.join(source,file),encode(data));
   const session=(name:string,text="hello",where=cwd,provider="local")=>{
     const transcript=[
       {type:"session",id:name,version:3,cwd:where,timestamp:"2026-01-12T12:00:00.000Z"},
       {type:"model_change",id:"a",parentId:null,provider,modelId:"m"},
       {type:"message",id:"b",parentId:"a",message:{role:"user",content:text,timestamp:1}},
     ].map(v=>JSON.stringify(v)).join("\n")+"\n";
     const file=path.join(source,"sessions","--old--",name+".jsonl");atomicWrite(file,transcript);return file;
   };
   const model={api:"openai-completions",baseUrl:"http://localhost:1234/v1",models:[{id:"m",name:"M",contextWindow:30000,maxTokens:4000}]};
   return {source,home,cwd,repo,put,session,model};
 }
 it("rejects changed sources, changed decisions, and cross-window confirmations",async()=>{
   const {source,repo,put}=await fixture();
   put("settings.json",{defaultThinkingLevel:"low"});
   const plan=await repo.importPi(source,false,false,{},undefined,{owner:"one"});
   await expect(repo.importPi(source,true,false,{},plan.revision,{owner:"two"})).rejects.toThrow("重新预览");
   await expect(repo.importPi(source,true,false,{decisions:{k:"skip"}},plan.revision,{owner:"one"})).rejects.toThrow("重新预览");
   put("mcp.json",{mcpServers:{added:{command:"node",enabled:false}}});
   await expect(repo.importPi(source,true,false,{},plan.revision,{owner:"one"})).rejects.toThrow("重新预览");
   expect(fs.existsSync(path.join(repo.storage.agentDir,"mcp.json"))).toBe(false);
 });
 it("reuses an identical provider for later sessions and preserves original branches",async()=>{
   const {source,repo,put,session,cwd,model}=await fixture();
   put("models.json",{providers:{local:model}});
   put("auth.json",{local:{type:"api_key",key:"PRIVATE_FIXTURE"}});
   const file=session("one");
   const preview=await repo.importPi(source);
   expect(JSON.stringify(preview)).not.toContain("PRIVATE_FIXTURE");
   await repo.importPi(source,true,false,{},preview.revision);
   session("two");
   const next=await repo.importPi(source);
   expect(next).toMatchObject({sessions:1,providers:0,providerConflictSessions:0,duplicates:1});
   await repo.importPi(source,true,false,{},next.revision);
   const {SessionManager}=await import("@earendil-works/pi-coding-agent");
   const folder=path.join(repo.storage.agentDir,"sessions",path.basename(SessionManager.create(cwd).getSessionDir()));
   expect((await SessionManager.list(cwd,folder)).map(s=>s.id).sort()).toEqual(["one","two"]);
   const before=fs.readFileSync(file,"utf8");
   fs.appendFileSync(file,JSON.stringify({type:"message",id:"c",parentId:"b",message:{role:"user",content:"extra",timestamp:3}})+"\n");
   const changed=await repo.importPi(source);
   const row=changed.entries!.find(v=>v.status==="updated")!;
   const selection={decisions:{[row.key]:"copy" as const}};
   const copy=await repo.importPi(source,false,false,selection);
   await repo.importPi(source,true,false,selection,copy.revision);
   expect(fs.readFileSync(path.join(folder,"one.jsonl"),"utf8")).toBe(before);
   expect(await SessionManager.list(cwd,folder)).toHaveLength(3);
   expect((await repo.importPi(source)).duplicates).toBe(2);
 });
 it("keeps invalid credentials and incomplete defaults out of independent MCP imports",async()=>{
   const {source,repo,put}=await fixture();
   put("auth.json",{bad:{type:"other"},deepseek:{type:"api_key",key:"sample"}});
   put("settings.json",{defaultProvider:"deepseek",defaultModel:"not-a-real-model",defaultThinkingLevel:"medium"});
   put("mcp.json",{mcpServers:{fixture:{command:"node",enabled:false,exposure:"deferred",toolExposure:{"read*":"codemode"}}}});
   const result=await repo.importPi(source,true);
   expect(result).toMatchObject({providers:1,mcpServers:1});
   expect(read(repo.files.settings)).toEqual({defaultThinkingLevel:"medium"});
   expect(read(repo.files.auth)).not.toHaveProperty("bad");
   atomicWrite(path.join(source,"auth.json"),'{"key": PRIVATE_FIXTURE}');
   expect(()=>repo.storage.read(path.join(source,"auth.json"))).toThrow(/^配置文件不是合法 JSON：[^(]*auth.json/);
   expect(JSON.stringify(await repo.importPi(source))).not.toContain("PRIVATE");
 });
 it("supports explicit project mapping, opt-in resources and verified post-copy reads",async()=>{
   const {source,repo,session,cwd,home}=await fixture();
   const file=session("portable","hello","C:\\work\\old","deepseek");
   atomicWrite(path.join(source,"skills","proof","SKILL.md"),"---\nname: proof\ndescription: testing\n---\nread me");
   atomicWrite(path.join(source,"extensions","proof.ts"),"throw Error('should not run')");
   atomicWrite(path.join(source,"prompts","review.md"),"Explain the changes.");
   const first=await repo.importPi(source);
   const resources=first.entries!.filter(e=>["skill","extension","prompt"].includes(e.group));
   expect(resources).toHaveLength(3);
   expect(resources.every(e=>e.action==="skip")).toBe(true);
   const key=first.entries!.find(e=>e.group==="project")!.key;
   const selection={paths:{[key]:cwd},decisions:Object.fromEntries(resources.map(e=>[e.key,"import" as const]))};
   const preview=await repo.importPi(source,false,false,selection);
   await repo.importPi(source,true,false,selection,preview.revision);
   expect(fs.existsSync(path.join(home,"skills","proof","SKILL.md"))).toBe(true);
   expect(fs.existsSync(path.join(home,"agent","extensions","proof.ts"))).toBe(true);
   expect(read(path.join(home,"system-prompts-v2.json")).modes[0]).toMatchObject({defaultEnabled:false,prompt:"Explain the changes."});
   const {SessionManager}=await import("@earendil-works/pi-coding-agent");
   const dir=path.join(repo.storage.agentDir,"sessions",path.basename(SessionManager.create(cwd).getSessionDir()));
   expect(SessionManager.open(path.join(dir,"portable.jsonl")).getHeader()?.cwd).toBe(cwd);
   expect(JSON.parse(fs.readFileSync(file,"utf8").split("\n")[0]).cwd).toBe("C:\\work\\old");
 });
 it("cancels staging without publishing files or project records",async()=>{
   const {source,repo,session,home}=await fixture();session("a");session("b");
   const ctrl=new AbortController();
   await expect(repo.importPi(source,true,false,{},undefined,{signal:ctrl.signal,progress:phase=>{if(phase==="stage")ctrl.abort()}})).rejects.toThrow();
   expect(read(path.join(home,"projects.json")).projects).toEqual([]);
   expect(fs.existsSync(path.join(repo.storage.agentDir,"sessions"))).toBe(false);
   expect(fs.readdirSync(home).some(s=>s.startsWith(".pi-import-"))).toBe(false);
 });
});

it("rolls back staged copies together with settings when the commit fails", async()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"pi-recovery-"));roots.push(root);
  const source=path.join(root,"source"),home=path.join(root,"target");
  const repo=await NativeConfig.create(new Store(home));
  atomicWrite(path.join(source,"settings.json"),encode({defaultThinkingLevel:"low"}));
  atomicWrite(path.join(source,"extensions","first.ts"),"export default function(){}");
  atomicWrite(path.join(source,"extensions","second.ts"),"export default function(){}");
  const plan=await repo.importPi(source);
  const decisions=Object.fromEntries(plan.entries!.filter(i=>i.group==="extension").map(e=>[e.key,"import" as const]));
  const review=await repo.importPi(source,false,false,{decisions});
  const original=fs.linkSync;
  let links=0;
  const spy=vi.spyOn(fs,"linkSync").mockImplementation((from,to)=>{
    if(++links===2)throw Error("simulated write error");
    original(from,to);
  });
  try{await expect(repo.importPi(source,true,false,{decisions},review.revision)).rejects.toThrow("simulated write error")}
  finally{spy.mockRestore()}
  expect(fs.existsSync(path.join(repo.storage.agentDir,"extensions","first.ts"))).toBe(false);
  expect(fs.existsSync(repo.files.settings)).toBe(false);
  expect(fs.existsSync(path.join(home,"native-config-transaction.json"))).toBe(false);
});

it("separates same-name providers, checks review again, and maps selected models and preferences",async()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"em-pi-copy-"));roots.push(root);
  const source=path.join(root,"pi"),repo=await NativeConfig.create(new Store(path.join(root,"home")));
  const models=(port:number)=>({providers:{local:{api:"openai-completions",baseUrl:"http://localhost:"+port+"/v1",
    models:["a","b"].map(id=>({id,name:id,contextWindow:30000,maxTokens:4000}))}}});
  atomicWrite(repo.files.models,encode(models(1111)));
  atomicWrite(repo.files.auth,encode({local:{type:"api_key",key:"old-token"}}));
  atomicWrite(path.join(source,"models.json"),encode(models(2222)));
  atomicWrite(path.join(source,"auth.json"),encode({local:{type:"api_key",key:"new-token"}}));
  atomicWrite(path.join(source,"settings.json"),encode({defaultProvider:"local",defaultModel:"b",modelThinkingLevels:{"local/b":"high"},cacheWarming:"idle"}));
  const first=await repo.importPi(source);
  const key=first.entries!.find(e=>e.group==="provider")!.key;
  const overrides={decisions:{[key]:"copy" as const},models:{[key]:["b"]}};
  const mapped=await repo.importPi(source,false,false,overrides);
  for(const e of mapped.entries!.filter(e=>e.group==="preference")) Object.assign(overrides.decisions,{[e.key]:"import"});
  const review=await repo.importPi(source,false,false,overrides);
  atomicWrite(repo.files.auth,encode({local:{type:"api_key",key:"rotated-token"}}));
  await expect(repo.importPi(source,true,false,overrides,review.revision)).rejects.toThrow("重新预览");
  const again=await repo.importPi(source,false,false,overrides);
  await repo.importPi(source,true,false,overrides,again.revision);
  const stored=read(repo.files.models).providers;
  expect(stored.local.baseUrl).toContain("1111");
  expect(stored["local-pi"].models.map((m:{id:string})=>m.id)).toEqual(["b"]);
  expect(read(repo.files.auth)).toMatchObject({local:{key:"rotated-token"},"local-pi":{key:"new-token"}});
  expect(read(repo.files.settings)).toMatchObject({defaultProvider:"local-pi",defaultModel:"b",modelThinkingLevels:{"local-pi/b":"high"},cacheWarming:"streaming"});
});

it("isolates an invalid model and skips executable credential references without invoking them", async()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"em-pi-invalid-provider-"));roots.push(root);
  const source=path.join(root,"pi"),repo=await NativeConfig.create(new Store(path.join(root,"home")));
  atomicWrite(path.join(source,"models.json"),encode({providers:{
    custom:{api:"openai-completions",baseUrl:"http://127.0.0.1:1234",models:[{id:"m",name:"M",contextWindow:4096,maxTokens:1024}]},
    invalid:{models:"bad"},dynamic:{apiKey:"!echo DEMO_SENTINEL"}
  }}));
  const review=await repo.importPi(source);
  expect(review.providers).toBe(1);
  expect(review.entries?.filter(e=>e.status==="invalid")).toHaveLength(2);
  expect(JSON.stringify(review)).not.toContain("DEMO_SENTINEL");
  await repo.importPi(source,true,false,{},review.revision);
  expect(Object.keys(read(repo.files.models).providers)).toEqual(["custom"]);
});
