import { describe, expect, it, vi } from "vitest";
import { SessionCoordinator } from "./session-coordinator";
import { getSessionInfo, getSessionMessages, listSessions } from "./session-service";
import { appEventBus } from "./app-event-bus";
import { backgroundShellRegistry } from "./background-shell/registry";
import { getRunningSummary } from "./task/registry";
import type { AgentService } from "./agent-service";
import type { ProjectService } from "./project-service";

vi.mock("./agent-service", () => ({ getPendingAskSnapshots: () => [] }));
vi.mock("./window-manager", () => ({ listOpenProjectIds: () => ["project-1"] }));
vi.mock("./session-service", () => ({
  getSessionInfo: vi.fn(),
  getSessionMessages: vi.fn(),
  listSessions: vi.fn(),
}));
vi.mock("./session-cache", () => ({ readCache: () => null }));
vi.mock("./background-shell/registry", () => ({ backgroundShellRegistry: { list: vi.fn(() => []) } }));
vi.mock("./task/registry", () => ({ getRunningSummary: vi.fn(() => ({ tasks: [] })) }));

describe("远程快照 usage", () => {
  it("assistant 历史消息与流式事件字段一致，不修改桌面读取到的原对象", async () => {
    const nativeMessage = { role: "assistant", content: [], usage: { input: 12, output: 8, cacheRead: 4, cacheWrite: 2 } };
    const nativeEntry = { type: "assistant", uuid: "a", session_id: "s", message: nativeMessage, parent_tool_use_id: null };
    vi.mocked(getSessionInfo).mockResolvedValue({ sessionId: "s" } as Awaited<ReturnType<typeof getSessionInfo>>);
    const before = appEventBus.currentSequence();
    vi.mocked(getSessionMessages).mockImplementationOnce(async () => {
      appEventBus.publish("agent:stream",{sessionId:"s",type:"user_message",details:{source:"mintbot",messageId:"run"}});
      return [nativeEntry] as Awaited<ReturnType<typeof getSessionMessages>>;
    });
    const coordinator = new SessionCoordinator(
      { get: () => ({ id: "project-1", path: "/tmp/p", exists: true }) } as unknown as ProjectService,
      { getChatStatus: () => "idle", getThinkingInfo: () => null, peekBufferedStream: () => [] } as unknown as AgentService,
    );

    const snapshot = await coordinator.getSessionSnapshot("project-1", "s");
    expect(snapshot.eventSequence).toBe(before);
    expect(appEventBus.eventsAfter(snapshot.eventSequence, e=>e.channel==="agent:stream")).toHaveLength(1);
    expect((snapshot.messages[0].message as typeof nativeMessage).usage).toEqual({
      inputTokens: 12, outputTokens: 8, cacheReadTokens: 4, cacheWriteTokens: 2,
    });
    expect(nativeMessage.usage).toEqual({ input: 12, output: 8, cacheRead: 4, cacheWrite: 2 });
  });
});

describe("session.list running snapshot", () => {
  it("matches the desktop spinner for foreground, delegated tasks and shells without mutating on-disk metadata", async () => {
    const rows = ["foreground", "delegation", "shell", "idle"].map(sessionId => ({ sessionId } as Awaited<ReturnType<typeof listSessions>>[number]));
    vi.mocked(listSessions).mockResolvedValue(rows);
    vi.mocked(getRunningSummary).mockReturnValue({ count: 1, tasks: [{ sessionId: "delegation", delegationId: "d", index: 0, title: "private task" }] });
    vi.mocked(backgroundShellRegistry.list).mockReturnValue([{ sessionId: "shell", logPath: "/private/shell", command: "private command" }] as ReturnType<typeof backgroundShellRegistry.list>);
    const coordinator = new SessionCoordinator(
      { get: () => ({ id: "project-1", path: "/tmp/p", exists: true }) } as unknown as ProjectService,
      { isSessionRunning: (id: string) => id === "foreground" } as unknown as AgentService,
    );
    const cursor = appEventBus.currentSequence();
    expect(await coordinator.listProjectSessions("project-1")).toEqual(rows.map((row, index) =>
      ({ ...row, running: index < 3, runningEventSequence: cursor })));
    expect(rows).toEqual(["foreground", "delegation", "shell", "idle"].map(sessionId => ({ sessionId })));
  });
});
