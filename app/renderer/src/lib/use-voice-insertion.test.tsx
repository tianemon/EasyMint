// @vitest-environment happy-dom
import { act, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { useVoiceInsertion } from "./use-voice-insertion";

it("inserts at the original selection after the mic button takes focus and restores the caret", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  function Composer() {
    const [draft, setDraft] = useState("前文选中后文");
    const input = useRef<HTMLTextAreaElement>(null);
    const voice = useVoiceInsertion(input, draft, () => draft, setDraft);
    return <><textarea ref={input} value={draft} onChange={event => setDraft(event.target.value)} />
      <button onClick={voice.begin}>start</button><button onClick={() => voice.insert("语音")}>finish</button></>;
  }
  try {
    await act(async () => { root.render(<Composer />); });
    const textarea = container.querySelector("textarea")!;
    const [start, finish] = container.querySelectorAll("button");
    textarea.focus();
    textarea.setSelectionRange(2, 4);
    await act(async () => { start!.focus(); start!.click(); });
    await act(async () => { finish!.focus(); finish!.click(); });
    expect(textarea.value).toBe("前文语音后文");
    expect([textarea.selectionStart, textarea.selectionEnd]).toEqual([4, 4]);
    expect(document.activeElement).toBe(textarea);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});
