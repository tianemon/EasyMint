import { getAgentDeliveryRules } from "./agent-context-rules";
import {AGENT_CORE} from "./agent-core";
const MINT_SYSTEM_PROMPT = AGENT_CORE;
const TASK_PROMPT = getAgentDeliveryRules("task");
import { describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { buildPrompt, createTaskTool } from "./task/tool";
import type { Store } from "./store";

vi.mock("electron",()=>({app:{isPackaged:false,getPath:()=>"/tmp"},BrowserWindow:{getAllWindows:()=>[]}}));
vi.mock("./pi-sdk",async importOriginal=>({...await importOriginal<typeof import("./pi-sdk")>(),getDefineToolFn:async()=>(definition:unknown)=>definition}));
const read=(file:string)=>fs.readFileSync(path.resolve(process.cwd(),file),"utf8");

describe("delegation and progress policy consistency",()=>{
 it("continues authorized creation work without the removed confirmation gate",()=>{
  const creation=read("resources/skills/creation-flow-techspec/SKILL.md");
  expect(creation).not.toContain("show_confirm_dev");
  expect(creation).toContain("沿用已有开发授权");
  expect(creation).toContain("根据运行情况修改技术方案");
  expect(creation).toContain("不重复要求同一有效批准");
 });
 it("keeps dispatch criteria in the task tool rather than the core or skills",()=>{
  const sources=[AGENT_CORE,...[
   "resources/skills/creation-guide/SKILL.md",
   "resources/skills/creation-flow-techspec/SKILL.md",
   "resources/prompts/easymint-handbook/start.md",
  ].map(read)];
  for(const source of sources) {
   expect(source).not.toMatch(/长(?:任务的?)?(?:中间)?上下文隔离|隔离大量中间上下文|执行方式沿用内置核心的协作原则/);
  }
 });
 it("uses meaningful tracking needs rather than a numeric stage threshold",()=>{
  expect(AGENT_CORE).toContain("需要持续跟踪或用户要求时维护进度");
  expect(AGENT_CORE).toContain("沿用已有任务和已完成工作");
  expect(AGENT_CORE).toContain("不为简单工作凑阶段或重复建单");
  expect(AGENT_CORE).not.toContain("三个以上");
 });
 it("removes contradictory legacy obligations from all active decision surfaces",()=>{
  const sources=[MINT_SYSTEM_PROMPT,TASK_PROMPT,read("resources/skills/creation-flow-techspec/SKILL.md"),read("resources/skills/creation-guide/SKILL.md")];
  for(const source of sources){
   expect(source).not.toMatch(/中等及以上(?:项目)?委派 Builder/);
   expect(source).not.toContain("必须委派（上下文保护");
   expect(source).not.toContain("Builder 编码 → Evaluator 验收");
   expect(source).not.toContain("继续 Builder/Evaluator 循环");
   expect(source).not.toContain("负责「想」");
   expect(source).not.toContain("两问都指向委派才委派");
   expect(source).not.toContain("委派实现的交 Evaluator 验收");
   expect(source).not.toContain("model/provider 可随时按需覆盖");
   expect(source).not.toContain("默认继承全局模型");
   expect(source).not.toContain("Mint 会调 Evaluator 验收你的产出");
   expect(source).not.toContain("验收是 Evaluator 的工作");
  }


  expect(TASK_PROMPT).not.toContain("Evaluator 会用浏览器/截图验收渲染，你无需");
  expect(TASK_PROMPT).toContain("不把自验推给后续验收者");
 });
 it("does not require exhaustive rereads, line-count task creation or redundant approval",()=>{
  expect(MINT_SYSTEM_PROMPT).not.toContain("把所有相关文件完整读一遍");
  expect(MINT_SYSTEM_PROMPT).not.toContain("每轮自行核实真实进度");
  expect(MINT_SYSTEM_PROMPT).not.toContain("拆完呈现确认");
  const docs=read("resources/skills/dev-docs/SKILL.md");
  expect(docs).not.toContain("修改或删除已有内容，先向用户列出要改的部分确认");
  expect(docs).toContain("已获同一对象与范围授权的文档更新直接执行");
 });
 it("does not expose retired project panels through built-in tools, skills or templates",async()=>{
  const {createProductTools}=await import("./builtin-mcp");
  const tools=await createProductTools("/fixture");
  expect(tools.map(tool=>tool.name)).not.toContain("refresh_tasks");
  expect(JSON.stringify(tools)).not.toMatch(/set_task_status|list_issues|set_issue_status/);
  expect(fs.existsSync("template/task.json")).toBe(false);
  for(const name of ["ui-sync","project-run"])expect(fs.existsSync("resources/skills/"+name+"/SKILL.md")).toBe(false);
 });
 it("exposes the intended purposes and asynchronous result contract in actual task metadata",async()=>{
  const task=await createTaskTool({cwd:"/fixture",agentDir:"/fixture",store:{} as Store,parentSessionId:"policy-test"});
  expect(task.description).toContain("互不依赖、可以同时推进");
  expect(task.description).toContain("主会话可以同时推进另一项");
  expect(task.description).toContain("当前环境中已配置并获准的能力");
  expect(task.description).toContain("结果随后异步返回主会话，不直接回复用户");
  expect(task.description).toContain("模型和思考等级沿用主会话");
  expect(task.description).not.toContain("上下文隔离");
  const schema=task.parameters as unknown as {properties:Record<string,unknown>;required:string[]};
  expect(JSON.stringify(schema)).not.toContain("taskId");
  expect(schema.properties.tasks).toBeDefined();
  expect(schema.properties.agent).toBeUndefined();
  expect(schema.properties.model).toBeUndefined();expect(schema.properties.provider).toBeUndefined();
 });
 it("keeps user todos separate from Mint chat progress",()=>{
  const service=read("app/main/services/agent-service.ts");
  expect(service).toContain("createUserTodoTool(projectPath)");
  expect(service).not.toMatch(/createTodoWriteTool|tools\/todo-tool/);
  expect(read("app/renderer/src/components/ChatPanel.tsx")).not.toContain("TodoStrip");
  for(const source of [AGENT_CORE,read("app/main/services/tools/user-todo-tool.ts")]){
   expect(source).not.toMatch(/todo_write|待办条/);
  }
 });
});

it("keeps the complete instruction once for either delegation input form",()=>{
 const text="核对原始数据".repeat(5000)+"最后一项";
 expect(buildPrompt("",text)).toBe(text);
 expect(buildPrompt(text,text).split(text)).toHaveLength(2);
 expect(buildPrompt("检查",text)).toContain(text);
});
