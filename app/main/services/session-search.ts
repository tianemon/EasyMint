import {
  matchSession,
  searchableEntries,
  sessionSearchPattern,
  type SearchableEntry,
  type SessionSearchResult,
} from "../../shared/session-search";
import { emHome } from "../utils/paths";
import { listProjectSessionJournals, readJournalEntries, type JournalInfo } from "./project-session-read";
import { listProjectSessionDrafts } from "./project-session-drafts";
import { decodeHistorySnapshot, readArchived, readTitles } from "./session-service";

interface Document {
  revision: string;
  title: string;
  entries: SearchableEntry[];
}

// A window and project own a single in-memory cache. A new query rechecks the directory and
// revisions, so rename, archive, rewind and a newly finished turn take effect.
export class SessionSearch {
  private readonly documents = new Map<string, Document>();
  private headers = new Map<string, JournalInfo>();
  private pending?: AbortController;

  constructor(
    readonly root: string,
    private readonly busy: (id: string) => boolean = () => false,
    private readonly home = emHome(),
  ) {}

  close(keepCache = false) {
    this.pending?.abort();
    if (!keepCache) {
      this.documents.clear();
      this.headers.clear();
    }
  }

  async search(query: string): Promise<SessionSearchResult> {
    this.pending?.abort();
    this.pending = new AbortController();
    const { signal } = this.pending;
    const result: SessionSearchResult = { hits: [], unavailable: 0 };
    if (!query.trim()) return result;
    const project = { path: this.root };
    const pattern = sessionSearchPattern(query);
    const journals = await listProjectSessionJournals(project, this.home, signal, this.headers);
    signal.throwIfAborted();
    this.headers = new Map(journals.map((row) => [row.file, row]));
    const archived = readArchived(this.home);
    const ids = new Set(journals.map((j) => j.id));
    const files = new Set(journals.filter((j) => !archived[j.id]).map((j) => j.file));
    for (const file of this.documents.keys()) if (!files.has(file)) this.documents.delete(file);
    for (const journal of journals) {
      signal.throwIfAborted();
      if (archived[journal.id]) continue;
      const busy = this.busy(journal.id);
      const revision = JSON.stringify([journal.id, journal.revision, busy]);
      let document = this.documents.get(journal.file);
      if (document?.revision !== revision) {
        try {
          const source = await readJournalEntries(project, journal, false, signal);
          signal.throwIfAborted();
          const snapshot = await decodeHistorySnapshot(source, project.path, journal.id, false);
          signal.throwIfAborted();
          const entries = searchableEntries(snapshot.messages, busy);
          const title = snapshot.title || entries.find((entry) => entry.kind === "user")?.text.slice(0, 30) || "新会话";
          document = { revision, title, entries };
          this.documents.set(journal.file, document);
        } catch {
          signal.throwIfAborted();
          // A missing or partially-written journal must not hide other matches.
          this.documents.delete(journal.file);
          result.unavailable++;
          continue;
        }
      }
      const title = journal.title || document.title;
      const matches = matchSession(
        { sessionId: journal.id, title, updatedAt: journal.modified },
        document.entries,
        pattern,
      );
      for (const hit of matches) result.hits.push(hit);
    }
    const drafts = listProjectSessionDrafts(this.root, this.home);
    if (!drafts.length) return result;
    const titles = readTitles(this.home);
    for (const draft of drafts) {
      if (ids.has(draft.id) || archived[draft.id]) continue;
      result.hits.push(
        ...matchSession(
          { sessionId: draft.id, title: titles[draft.id] || draft.title, updatedAt: draft.createdAt },
          [],
          pattern,
        ),
      );
    }
    return result;
  }
}
