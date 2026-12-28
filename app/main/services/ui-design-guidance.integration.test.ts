import { getPromptDefaults } from "./system-prompt-manager";
const UI_DESIGN_PROMPT = getPromptDefaults().modes.find(item => item.id === "ui-design")!.prompt;
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ app: { isPackaged: false, getPath: () => os.tmpdir() }, BrowserWindow: { getAllWindows: () => [] } }));
let root: string;
const priorHome = process.env.EASYMINT_HOME, priorPi = process.env.PI_CODING_AGENT_DIR;
beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "em-ui-guidance-"));
  process.env.EASYMINT_HOME = root;
  process.env.PI_CODING_AGENT_DIR = path.join(root, "agent");
  fs.mkdirSync(process.env.PI_CODING_AGENT_DIR);
});
afterAll(() => {
  if (priorHome === undefined) delete process.env.EASYMINT_HOME; else process.env.EASYMINT_HOME = priorHome;
  if (priorPi === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = priorPi;
  fs.rmSync(root, { recursive: true, force: true });
});
it("loads UI design guidance through the actual SDK skill location and read tool", async () => {
  const [{ Store }, { saveProjectDesign }, { createPiSession, disposePiSession }] = await Promise.all([
    import("./store"), import("./project-design"), import("./pi-session"),
  ]);
  const project = path.join(root, "project"); fs.mkdirSync(project);
  saveProjectDesign(project, { styleId: "glass" }, "technical", path.resolve("resources"));
  const store = new Store(root);
  const {scanSkills, toggleSkill} = await import("./skill-service");
  const preset = scanSkills(project).find(row => row.name === "ui-aesthetic")!;
  expect(preset.enabled).toBe(false);
  toggleSkill(preset.name, true, preset.path, project);
  const manager = await import("./system-prompt-manager");
  const enhanced = manager.conversationPromptBlocks(["ui-design"])["协作模式"], standard = manager.conversationPromptBlocks([])["协作模式"];
  expect(enhanced).toContain(UI_DESIGN_PROMPT);
  expect(standard).not.toContain(UI_DESIGN_PROMPT);
  const session = await createPiSession({ cwd:project,agentDir:process.env.PI_CODING_AGENT_DIR!,store,systemPrompt:enhanced,permissionMode:"standard",canUseTool:async()=>({behavior:"allow"}) });
  try {
    const skill = session.resourceLoader.getSkills().skills.find(skill=>skill.name==="ui-aesthetic");
    expect(skill).toBeDefined();
    expect(skill!.filePath).toBe(path.resolve("resources/skills/ui-aesthetic/SKILL.md"));
    expect(session.systemPrompt).toContain(skill!.filePath);
    expect(session.systemPrompt).toContain(enhanced);
    const read = session.agent.state.tools.find(tool=>tool.name==="read")!;
    const content = await read.execute("load-ui-craft",{path:skill!.filePath},new AbortController().signal);
    const body = JSON.stringify(content.content);
    expect(body).toContain("references/style-craft.md");
    expect(fs.existsSync(path.join(skill!.baseDir,"references/style-craft.md"))).toBe(true);
  } finally { await disposePiSession(session); }
}, 20000);
