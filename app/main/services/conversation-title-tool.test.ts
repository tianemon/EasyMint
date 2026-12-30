import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { createConversationTitleTool } from "./conversation-title-tool";
import type { AgentSession } from "./pi-sdk";
import { createPiSession, disposePiSession } from "./pi-session";
import { Store } from "./store";

vi.mock("electron", () => ({
  app: { isPackaged: false, getPath: () => os.tmpdir() },
  BrowserWindow: { getFocusedWindow: () => null, getAllWindows: () => [] },
}));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it("keeps the model's title intact and respects a later manual rename", async () => {
  const session = { sessionName: "", setSessionName(name: string) { this.sessionName = name; } };
  const tool = createConversationTitleTool(() => session as unknown as AgentSession);
  const name = (title: string) => tool.execute("call", { title }, undefined, undefined, {} as never);
  expect(tool.defaultActive).toBe(true);
  const title = "👩‍💻".repeat(16) + "…";
  await name(title);
  expect(session.sessionName).toBe(title);
  await name("更新标题");
  expect(session.sessionName).toBe("更新标题");
  session.sessionName = "手动改名";
  await name("迟到的标题");
  expect(session.sessionName).toBe("手动改名");
});

it("registers a real Pi tool and writes the title through the SDK rename event", async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "project-title-"));
  const home = path.join(root, "data"), agentDir = path.join(home, "agent"), cwd = path.join(root, "project");
  vi.spyOn(os, "homedir").mockReturnValue(root);
  vi.stubEnv("EASYMINT_HOME", home);
  vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);
  mkdirSync(cwd);
  const session = await createPiSession({ cwd, agentDir, store: new Store(home), deliveryMode: "conversation" });
  try {
    const events: string[] = [];
    session.subscribe(event => events.push(event.type));
    const tool = session.agent.state.tools.find(item => item.name === "conversation_title")!;
    expect(tool).toBeDefined();
    await tool.execute("first", { title: "优化项目会话标题" });
    expect(session.sessionName).toBe("优化项目会话标题");
    expect(events).toContain("session_info_changed");
    expect(session.getActiveToolNames()).toContain("conversation_title");
  } finally {
    await disposePiSession(session);
    rmSync(root, { recursive: true, force: true });
  }
});
