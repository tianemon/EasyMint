import { useCallback, useLayoutEffect, useRef, useState, type SetStateAction } from "react";
import { toast } from "../components/ui/Toast";
import { uiText } from "./i18n";

export function useComposerDraft(key: string, newConversationKey?: string) {
  const [draft, setDraft] = useState({ key, text: "" });
  const current = useRef(draft);
  const saveFailed = useRef(false);

  useLayoutEffect(() => {
    const previous = current.current;
    const moveFrom = previous.key !== key && previous.key === newConversationKey ? previous.key : undefined;
    const initial = previous.key === key ? previous : { key, text: moveFrom ? previous.text : "" };
    if (initial !== previous) {
      current.current = initial;
      setDraft(initial);
    }

    const storage = window.electronAPI?.composerDrafts;
    if (!storage) return;
    let active = true;
    const load = moveFrom && storage.move ? storage.move(moveFrom, key) : storage.read(key);
    void load.then(text => {
      if (!active || current.current !== initial || text === initial.text) return;
      const restored = { key, text };
      current.current = restored;
      setDraft(restored);
    }, () => {
      if (active) toast(uiText("ui.ChatInput.draftReadFailed"));
    });
    return () => { active = false; };
  }, [key, newConversationKey]);

  const setText = useCallback((update: SetStateAction<string>) => {
    const previous = current.current;
    if (previous.key !== key) return;
    const text = typeof update === "function" ? update(previous.text) : update;
    if (text === previous.text) return;
    const next = { key, text };
    current.current = next;
    setDraft(next);
    void window.electronAPI?.composerDrafts?.save(key, text).then(() => {
      saveFailed.current = false;
    }, () => {
      if (saveFailed.current) return;
      saveFailed.current = true;
      toast(uiText("ui.ChatInput.draftSaveFailed"));
    });
  }, [key]);

  const getText = useCallback(() => current.current.key === key ? current.current.text : "", [key]);

  return [draft.key === key ? draft.text : "", setText, getText] as const;
}
