import { DOCUMENT_SEED, documentTransaction } from "./document-store";
import { applyMemoryEdits } from "./markdown";

export interface ProjectHistoryNote {
  date: string;
  sessionId: string;
  turnRef: string;
  summary: string;
}

export function projectHistorySource(paragraph: string) {
  const source = /\n来源：会话 `([^`\r\n]+)`，轮次 `([^`\r\n]+)`$/u.exec(paragraph.trimEnd());
  if (source) {
    try { return { sessionId: decodeURIComponent(source[1]), turnRef: decodeURIComponent(source[2]) }; }
    catch { /* Handwritten Markdown may contain an ordinary percent sign. */ }
  }
}

/** The source line makes replaying a completed turn safe even when its new wording differs. */
export function appendProjectHistory(file: string, notes: ProjectHistoryNote[]): void {
  documentTransaction(file, (saved, write) => {
    let content = saved ?? DOCUMENT_SEED;
    for (const note of notes) {
      const source = `来源：会话 \`${encodeURIComponent(note.sessionId)}\`，轮次 \`${encodeURIComponent(note.turnRef)}\``;
      if (content.split(/\r?\n/u).includes(source)) continue;
      content = applyMemoryEdits(content, [{ markdown: `${note.date} · ${note.summary}\n${source}` }]);
    }
    if (content !== (saved ?? DOCUMENT_SEED)) write(content);
  });
}
