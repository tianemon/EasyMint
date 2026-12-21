import { useCallback, useLayoutEffect, useRef, type RefObject } from "react";

/** Keep the selection belonging to the recording, even when the mic button takes focus. */
export function useVoiceInsertion(textarea: RefObject<HTMLTextAreaElement | null>, draft: string,
  getDraft: () => string, setDraft: (text: string) => void) {
  const anchor = useRef<{ draft: string; start: number; end: number } | undefined>(undefined);
  const pending = useRef<{ text: string; cursor: number } | undefined>(undefined);
  function selection(value: string) {
    const element = textarea.current;
    return { draft: value, start: element?.selectionStart ?? value.length, end: element?.selectionEnd ?? value.length };
  }
  function begin() { anchor.current = selection(getDraft()); }
  const restore = useCallback(() => {
    const next = pending.current;
    pending.current = undefined;
    const element = textarea.current;
    if (next && element?.value === next.text) {
      element.focus({ preventScroll: true });
      element.setSelectionRange(next.cursor, next.cursor);
    }
  }, [textarea]);
  useLayoutEffect(restore, [draft, restore]);
  function insert(transcript: string) {
    const value = getDraft();
    // If the draft changed while recognizing speech, use its current selection.
    const range = anchor.current?.draft === value && document.activeElement !== textarea.current
      ? anchor.current : selection(value);
    anchor.current = undefined;
    const start = Math.min(range.start, value.length), end = Math.min(range.end, value.length);
    const text = value.slice(0, start) + transcript + value.slice(end);
    pending.current = { text, cursor: start + transcript.length };
    setDraft(text);
    if (text === value) restore();
  }
  return { begin, insert };
}
