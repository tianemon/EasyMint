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

function fixture() {
  const naming = createConversationTitleTool();
  const session = {
    sessionId: "one", sessionName: undefined as string | undefined,
    getActiveToolNames: () => ["read", naming.tool.name, "edit"],
    setActiveToolsByName: vi.fn(), setSessionName: vi.fn(),
  };
  naming.bind(session as unknown as AgentSession);
  naming.onUserMessage();
  const name = (title: string) => naming.tool.execute("call", { title }, undefined, undefined, {} as never);
  return { session, naming, name };
}

it.each([
  ["中文".repeat(10), "中文".repeat(7) + "中"],
  ["a".repeat(35), "a".repeat(30)],
  ["优化流式输出…", "优化流式输出"],
  ["Fix sidebar spacing...", "Fix sidebar spacing"],
  ["  MiBo，头像与昵称\n排版  ", "MiBo，头像与昵称 排版"],
  ["项目" + "a".repeat(25) + "字", "项目" + "a".repeat(25)],
  ["👩‍💻".repeat(16), "👩‍💻".repeat(15)],
])("bounds the model's title without an ellipsis: %s", async (input, expected) => {
  const { name, session } = fixture();
  await name(input);
  expect(session.setSessionName).toHaveBeenCalledWith(expected);
  expect(session.setActiveToolsByName).toHaveBeenCalledWith(["read", "edit"]);
  await expect(name("重复命名")).rejects.toThrow();
  expect(session.setSessionName).toHaveBeenCalledOnce();
});

it("leaves an unnamed session unnamed when skipped and protects manual and switched sessions", async () => {
  for (const scenario of ["skipped", "next", "manual", "switch"]) {
    const { session, naming, name } = fixture();
    if (scenario === "skipped") naming.close();
    if (scenario === "next") naming.onUserMessage();
    if (scenario === "manual") session.sessionName = "手动改名";
    if (scenario === "switch") session.sessionId = "two";
    await expect(name("模型的标题")).rejects.toThrow();
    expect(session.setSessionName).not.toHaveBeenCalled();
  }
});

it("registers a real Pi tool and writes the title through the SDK rename event", async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "project-title-"));
  const home = path.join(root, "data"), agentDir = path.join(home, "agent"), cwd = path.join(root, "project");
  vi.spyOn(os, "homedir").mockReturnValue(root);
  vi.stubEnv("EASYMINT_HOME", home);
  vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);
  mkdirSync(cwd);
  const naming = createConversationTitleTool();
  const session = await createPiSession({ cwd, agentDir, store: new Store(home), deliveryMode: "conversation", initialTitleTool: naming.tool });
  try {
    naming.bind(session);
    naming.onUserMessage();
    const events: string[] = [];
    session.subscribe(event => events.push(event.type));
    const tool = session.agent.state.tools.find(item => item.name === naming.tool.name)!;
    expect(tool).toBeDefined();
    await tool.execute("first", { title: "优化项目会话标题", _intent: "概括本次对话" });
    expect(session.sessionName).toBe("优化项目会话标题");
    expect(events).toContain("session_info_changed");
    expect(session.getActiveToolNames()).not.toContain(naming.tool.name);
  } finally {
    await disposePiSession(session);
    rmSync(root, { recursive: true, force: true });
  }
});
