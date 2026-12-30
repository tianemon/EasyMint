/** WebView entry. Only the typed paper commands cross the native bridge. */
import { createRoot } from "react-dom/client";
import { createRef } from "react";
import { emptyView, type Command, type PaperPort, type PaperView } from "@shared/paper/client";
import type { Section } from "@shared/paper/model";
import PaperWorkspace from "./Workspace";
import type { Jump } from "./common";

interface Appearance {
  colors: Record<string, string>;
  dark: boolean;
  insets?: { top: number; bottom: number; left: number; right: number };
}
type Message =
  | {
      type: "init";
      section: Section | "schedule";
      jump?: Jump;
      appearance: Appearance;
      view: PaperView;
    }
  | { type: "view"; view: PaperView; order: string[] }
  | { type: "appearance"; appearance: Appearance }
  | { type: "back" }
  | { type: "result"; id: number; value?: unknown; error?: string };
declare global {
  interface Window {
    ReactNativeWebView: { postMessage: (s: string) => void };
    receivePaper: (message: Message) => void;
  }
}
const send = (value: unknown) => window.ReactNativeWebView.postMessage(JSON.stringify(value));
let view = emptyView();
let next = 0;
const back = createRef<(() => boolean) | null>();
const root = createRoot(document.getElementById("root")!);
const pending = new Map<number, { resolve: (value: unknown) => void; reject: (err: Error) => void }>();
const listeners = new Set<() => void>();
function request<T>(action: Command | {type:"computer-plans"} | { type: "pick-files"; dir:string } | { type: "export"; name: string; data: string }): Promise<T> {
  return new Promise((resolve, reject) => {
    const id = ++next;
    pending.set(id, { resolve: (result) => resolve(result as T), reject });
    send({ type: "command", id, action });
  });
}
const listComputer = () => request<import("@shared/paper/model").ScheduleSummary[]>({type:"computer-plans"});
const port: PaperPort = {
  view: () => view,
  subscribe: (fn) => {
    listeners.add(fn);
    return () => {
      listeners.delete(fn);
    };
  },
  command: request,
};
const onChat = (draft?: string) => send({ type: "chat", draft });
const onClose = () => send({ type: "close" });
const saveFile = async (name: string, blob: Blob) => {
  const data = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
  await request({ type: "export", name, data });
};
function theme({ colors, dark, insets }: Appearance) {
  for (const side of ["top", "bottom", "left", "right"] as const) {
    document.documentElement.style.setProperty("--paper-" + side, (insets?.[side] ?? 0) + "px");
  }
  for (const [token, value] of Object.entries(colors))
    document.documentElement.style.setProperty("--color-" + token, value);
  document.documentElement.style.colorScheme = dark ? "dark" : "light";
  document.documentElement.dataset.theme = dark ? "dark" : "light";
}
window.receivePaper = (message) => {
  switch (message.type) {
    case "init":
      view = message.view;
      theme(message.appearance);
      root.render(
        <PaperWorkspace
          port={port}
          locale="zh-CN"
          section={message.section}
          mobile
          back={back}
          jump={message.jump}
          saveFile={saveFile}
          listComputer={listComputer}
          pickFiles={dir => request<void>({ type:"pick-files",dir })}
          onChat={onChat}
          onClose={onClose}
        />,
      );
      break;
    case "view": {
      const items = new Map(view.items.map((item) => [item.id, item]));
      for (const item of message.view.items) items.set(item.id, item);
      view = { ...message.view, items: message.order.flatMap((id) => items.get(id) ?? []) };
      listeners.forEach((fn) => fn());
      break;
    }
    case "appearance":
      theme(message.appearance);
      break;
    case "back":
      if (!back.current?.()) send({ type: "close" });
      break;
    case "result": {
      const handler = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) handler?.reject(new Error(message.error));
      else handler?.resolve(message.value);
      break;
    }
  }
};
send({ type: "ready" });
