// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import type { MemoryDocument, MemoryView } from "@shared/memory";
import { MemoryTab } from "./MemoryTab";
import { uiI18n } from "../../lib/i18n";

let host: HTMLDivElement, root: Root, view: MemoryView, documentValue: MemoryDocument, changed: () => void;
const readDocument = vi.fn(), saveDocument = vi.fn(), configure = vi.fn();
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await uiI18n.changeLanguage("zh-CN");
  view = { settings: { enabled: true, background: false }, status: { pending: 8 } };
  documentValue = { file: "/synthetic/MEMORY.md", hash: "a".repeat(64), content: "# 我的记忆\n\n用户原文。\n" };
  readDocument.mockReset().mockImplementation(async () => structuredClone(documentValue));
  saveDocument.mockReset().mockImplementation(async content => documentValue = { ...documentValue, content, hash: "b".repeat(64) });
  configure.mockReset().mockImplementation(async patch => view.settings = { ...view.settings, ...patch });
  Object.assign(window, { electronAPI: { memory: {
    state: async () => structuredClone(view), onChanged: (cb: () => void) => { changed = cb; return () => {}; },
    readDocument, saveDocument, configure,
  } } });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(createElement(MemoryTab)));
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const button = (text: string) => [...host.querySelectorAll("button")].find(node => node.textContent === text);
const input = async (field: HTMLTextAreaElement, value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, value);
  field.dispatchEvent(new Event("input", { bubbles: true }));
});

it("shows two slider switches and the editable document, with a save action only after editing", async () => {
  expect(host.querySelectorAll('[role="switch"]')).toHaveLength(2);
  expect(host.querySelector('[role="checkbox"],select,input')).toBeNull();
  const field = host.querySelector("textarea")!;
  expect(field.readOnly || field.disabled).toBe(false);
  expect(field.value).toBe(documentValue.content);
  expect(button("保存")).toBeUndefined();
  await input(field, "# MEMORY\n\n用户新的原文。");
  await act(async () => button("保存")!.click());
  expect(saveDocument).toHaveBeenCalledExactlyOnceWith("# MEMORY\n\n用户新的原文。", "a".repeat(64), "global");
  expect(button("保存")).toBeUndefined();
  expect(field.value).toBe(documentValue.content);
});

it("keeps an unsaved draft when the file changes, and can reload instead of overwriting the new file", async () => {
  const field = host.querySelector("textarea")!;
  await input(field, "这段是我的修改");
  documentValue = { ...documentValue, content: "# MEMORY\n\n从会话中新增的内容", hash: "b".repeat(64) };
  await act(async () => changed());
  expect(field.value).toBe("这段是我的修改");
  saveDocument.mockRejectedValueOnce(new Error("MEMORY.md 已更新"));
  await act(async () => button("保存")!.click());
  expect(host.textContent).toContain("MEMORY.md 已更新");
  expect(field.value).toBe("这段是我的修改");
  await act(async () => button("取消")!.click());
  expect(field.value).toBe(documentValue.content);
});

it("keeps the document editable with the memory feature turned off", async () => {
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="启用记忆"]')!.click());
  expect(configure).toHaveBeenCalledExactlyOnceWith({ enabled: false });
  expect(host.querySelector<HTMLButtonElement>('[aria-label="后台自动整理"]')!.disabled).toBe(true);
  expect(host.querySelector("textarea")!.disabled).toBe(false);
});

it("retains the visible document on a refresh error and recovers on the next update", async () => {
  readDocument.mockRejectedValueOnce(new Error("synthetic document failure"));
  await act(async () => changed());
  expect(host.textContent).toContain("synthetic document failure");
  expect(host.querySelector("textarea")!.value).toBe(documentValue.content);
  documentValue = { ...documentValue, content: "# MEMORY\nRecovered" };
  await act(async () => changed());
  expect(host.querySelector("textarea")!.value).toBe(documentValue.content);
  expect(host.textContent).not.toContain("synthetic document failure");
});

it("uses one editor for both scopes and keeps a draft tied to its file", async () => {
  const bot = { file: "/synthetic/BOT_MEMORY.md", hash: "c".repeat(64), content: "# MEMORY\n\n专属正文。" };
  readDocument.mockImplementation(async scope => structuredClone(scope === "bot" ? bot : documentValue));
  saveDocument.mockImplementationOnce(async content => ({ ...bot, content }));
  await act(async () => button("全局记忆")!.click());
  const option = document.querySelectorAll<HTMLButtonElement>('[role="option"]');
  await act(async () => [...option].find(node => node.textContent === "MintBot 记忆")!.click());
  const field = host.querySelector("textarea")!;
  expect(field.getAttribute("aria-label")).toBe("BOT_MEMORY.md");
  expect(field.value).toBe(bot.content);
  await input(field, "修改专属正文。");
  expect(button("MintBot 记忆")!.disabled).toBe(true);
  await act(async () => button("保存")!.click());
  expect(saveDocument).toHaveBeenCalledExactlyOnceWith("修改专属正文。", bot.hash, "bot");
});
