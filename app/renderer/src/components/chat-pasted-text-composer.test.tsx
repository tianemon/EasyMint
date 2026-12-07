// @vitest-environment happy-dom
import { act, createElement, createRef, useState, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { ChatInput } from "./ChatInput";
import { projectUserChatText } from "./chat-utils";
import { LEGACY_PASTED_TEXT_NOTE, PASTED_TEXT_NOTE } from "@shared/pasted-text";

vi.mock("./AgentBar", () => ({ AgentBar: () => null }));
vi.mock("./ShellBar", () => ({ ShellBar: () => null }));
vi.mock("./TodoButton", () => ({ TodoButton: () => null }));
vi.mock("./PlanUsageButton", () => ({ PlanUsageButton: () => null }));

it("keeps the attachment while hiding its delivery instructions when history is reopened", () => {
  const path = "/uploads/pasted-text-11111111-1111-4111-8111-111111111111.txt";
  const result = projectUserChatText(`[File #1: ${path}]\n\n${PASTED_TEXT_NOTE}\n\n请处理`);
  expect(result.text).toBe("请处理");
  expect(result.attaches).toMatchObject([{ path, kind: "doc" }]);
  expect(projectUserChatText(`[File #1: ${path}]\n${LEGACY_PASTED_TEXT_NOTE}\n请处理`).text).toBe("请处理");
  expect(projectUserChatText(PASTED_TEXT_NOTE).text).toBe(PASTED_TEXT_NOTE);
});

it("attaches a large paste and blocks sending until the file is ready", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const old = window.electronAPI;
  let finish!: (file: { id: string; path: string; name: string; size: number }) => void;
  const savePastedText = vi.fn((_text: string) => new Promise<{ id: string; path: string; name: string; size: number }>(resolve => { finish = resolve; }));
  const send = vi.fn();
  const fallbackPaste = vi.fn();
  Object.assign(window, { electronAPI: { platform: "darwin", file: { savePastedText },
    composerDrafts: { read: async () => "请处理", save: async () => {} } } });
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  function Harness() {
    const [attaches, setAttaches] = useState<ComponentProps<typeof ChatInput>["attaches"]>([]);
    return <ChatInput projectPath="/project" sessionId="test" draftKey="session:test" busy={false}
      attaches={attaches} setAttaches={setAttaches} onSend={text => send(text, attaches)} onOptimizePrompt={async value => value}
      onStop={() => {}} onPaste={fallbackPaste} imgInputRef={createRef()} docInputRef={createRef()}
      onImgChange={() => {}} onDocChange={() => {}} permissionMode="standard" onPermissionModeChange={() => {}}
      chatModel="" onModelChange={() => {}} thinkingLevel="off" onStatsClick={() => {}} />;
  }
  try {
    await act(async () => root.render(createElement(Harness)));
    const field = host.querySelector("textarea")!;
    expect(field.value).toBe("请处理");
    function paste(text: string) {
      const event = new Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "clipboardData", { value: { files: [], items: [], getData: () => text } });
      field.dispatchEvent(event);
      return event;
    }
    expect(paste("短文字").defaultPrevented).toBe(false);
    expect(fallbackPaste).toHaveBeenCalledOnce();
    const image = new File(["image"], "image.png", { type: "image/png" });
    const filePaste = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(filePaste, "clipboardData", { value: { files: [image], items: [], getData: () => "x".repeat(5_000) } });
    field.dispatchEvent(filePaste);
    expect(fallbackPaste).toHaveBeenCalledTimes(2);
    expect(savePastedText).not.toHaveBeenCalled();
    const text = "大段中文内容".repeat(1_000);
    await act(async () => { expect(paste(text).defaultPrevented).toBe(true); });
    expect(savePastedText).toHaveBeenCalledWith(text, "session:test");
    expect(host.querySelector<HTMLButtonElement>(".send-btn")?.disabled).toBe(true);
    await act(async () => field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })));
    expect(send).not.toHaveBeenCalled();
    await act(async () => finish({ id: "1", path: "/uploads/pasted.txt", name: "pasted.txt", size: 1 }));
    expect(host.textContent).toContain("pasted.txt");
    await act(async () => host.querySelector<HTMLButtonElement>(".send-btn")!.click());
    expect(send).toHaveBeenCalledWith("请处理", [{ name: "pasted.txt", path: "/uploads/pasted.txt", kind: "doc" }]);
  } finally {
    await act(async () => root.unmount()); host.remove(); Object.assign(window, { electronAPI: old }); vi.unstubAllGlobals();
  }
});

it("restores the original paste if saving a project attachment fails", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const old = window.electronAPI;
  Object.assign(window, { electronAPI: { platform: "darwin", file: { savePastedText: async () => { throw new Error("disk full"); } },
    composerDrafts: { read: async () => "保留原文", save: async () => {} } } });
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<ChatInput projectPath="/project" sessionId="failure" draftKey="failure" busy={false}
      attaches={[]} setAttaches={() => {}} onSend={() => {}} onOptimizePrompt={async value => value} onStop={() => {}} onPaste={() => {}}
      imgInputRef={createRef()} docInputRef={createRef()} onImgChange={() => {}} onDocChange={() => {}}
      permissionMode="standard" onPermissionModeChange={() => {}} chatModel="" onModelChange={() => {}} thinkingLevel="off" onStatsClick={() => {}} />));
    const field = host.querySelector("textarea")!;
    field.setSelectionRange(field.value.length, field.value.length);
    const text = "没有丢失".repeat(1_300);
    await act(async () => {
      const event = new Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "clipboardData", { value: { files: [], items: [], getData: () => text } });
      field.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(true);
    });
    expect(field.value).toBe("保留原文" + text);
  } finally {
    await act(async () => root.unmount()); host.remove(); Object.assign(window, { electronAPI: old }); vi.unstubAllGlobals();
  }
});

it("restores a failed paste into the session when a new chat binds during saving", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const old = window.electronAPI;
  let fail!: (error: Error) => void;
  const drafts = new Map<string, string>();
  Object.assign(window, { electronAPI: { platform: "darwin",
    file: { savePastedText: () => new Promise((_resolve, reject) => { fail = reject; }) },
    composerDrafts: { read: async (key: string) => drafts.get(key) ?? "", save: async (key: string, text: string) => { drafts.set(key, text); },
      move: async () => "" } } });
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  function Harness({ owner }: { owner: string }) {
    const [attaches, setAttaches] = useState<ComponentProps<typeof ChatInput>["attaches"]>([]);
    return <ChatInput projectPath="/project" sessionId="test" draftKey={owner} newConversationDraftKey="project:one" busy={false}
      attaches={attaches} setAttaches={setAttaches} onSend={() => {}} onOptimizePrompt={async value => value} onStop={() => {}} onPaste={() => {}}
      imgInputRef={createRef()} docInputRef={createRef()} onImgChange={() => {}} onDocChange={() => {}}
      permissionMode="standard" onPermissionModeChange={() => {}} chatModel="" onModelChange={() => {}} thinkingLevel="off" onStatsClick={() => {}} />;
  }
  try {
    await act(async () => root.render(<Harness owner="project:one" />));
    const text = "待恢复的文字".repeat(1_000);
    await act(async () => {
      const event = new Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "clipboardData", { value: { files: [], items: [], getData: () => text } });
      host.querySelector("textarea")!.dispatchEvent(event);
    });
    await act(async () => root.render(<Harness owner="session:new" />));
    await act(async () => fail(new Error("disk full")));
    expect(host.querySelector("textarea")!.value).toBe(text);
    expect(drafts.get("session:new")).toBe(text);
  } finally {
    await act(async () => root.unmount()); host.remove(); Object.assign(window, { electronAPI: old }); vi.unstubAllGlobals();
  }
});

it("prevents sending while pasted drafts load and allows retry after a read failure", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const old = window.electronAPI;
  const send = vi.fn(), retry = vi.fn();
  Object.assign(window, { electronAPI: { platform:"darwin", composerDrafts:{read:async()=>"请处理",save:async()=>{}} } });
  const host=document.createElement("div");document.body.append(host);const root=createRoot(host);
  function render(status?: "loading"|"failed") {
    return <ChatInput projectPath="/project" sessionId="test" draftKey="session:test" busy={false}
      attaches={[]} setAttaches={()=>{}} pastedDraftStatus={status} onRetryPastedDraft={retry} onSend={send}
      onOptimizePrompt={async value=>value} onStop={()=>{}} onPaste={()=>{}} imgInputRef={createRef()} docInputRef={createRef()}
      onImgChange={()=>{}} onDocChange={()=>{}} permissionMode="standard" onPermissionModeChange={()=>{}}
      chatModel="" onModelChange={()=>{}} thinkingLevel="off" onStatsClick={()=>{}} />;
  }
  try {
    await act(async()=>root.render(render("loading")));
    expect(host.querySelector<HTMLButtonElement>(".send-btn")?.disabled).toBe(true);
    await act(async()=>host.querySelector("textarea")!.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true,cancelable:true})));
    expect(send).not.toHaveBeenCalled();
    await act(async()=>root.render(render("failed")));
    expect(host.querySelector('[role="alert"]')).not.toBeNull();
    await act(async()=>host.querySelector<HTMLButtonElement>('[role="alert"] button')!.click());
    expect(retry).toHaveBeenCalledOnce();
    await act(async()=>root.render(render()));
    expect(host.querySelector<HTMLButtonElement>(".send-btn")?.disabled).toBe(false);
  } finally { await act(async()=>root.unmount());host.remove();Object.assign(window,{electronAPI:old});vi.unstubAllGlobals(); }
});
