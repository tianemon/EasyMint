import { openDB } from "idb";
import { extractHeader, type LibraryHeader, type LocalPages } from "@shared/paper/client";

export function localPages(scope: string): LocalPages {
  const db = openDB("mibo-pages-" + scope, 1, {
    upgrade(storage) {
      storage.createObjectStore("library");
      storage.createObjectStore("parts");
    },
  });
  return {
    async load() {
      const read = (await db).transaction("library", "readonly").store;
      const [header, copies] = await Promise.all([
        read.get("header") as Promise<LibraryHeader | undefined>,
        read.getAll(IDBKeyRange.lowerBound("row:")),
      ]);
      if (header) return { ...header, copies: Object.fromEntries(copies.map((c) => [c.id, c])) };
    },
    async save(state, touched) {
      const transaction = (await db).transaction("library", "readwrite");
      const table = transaction.store;
      if (((await table.get("header"))?.version ?? 0) !== state.version - 1) return false;
      await Promise.all([
        table.put(extractHeader(state), "header"),
        ...touched.map((id) => state.copies[id] ? table.put(state.copies[id], "row:" + id) : table.delete("row:" + id)),
      ]);
      await transaction.done;
      return true;
    },
    async readPart(id, offset) {
      return (await db).get("parts", id + ":" + offset);
    },
    async writePart(id, offset, data) {
      await (await db).put("parts", data, id + ":" + offset);
    },
  };
}
