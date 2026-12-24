import { allPageKeys, type AssetCache, type PackageDirectory } from "@shared/mibo-package";

// Only static page resources are persisted. They are keyed by the authenticated
// pairing and immutable release, never by a filename supplied by the plugin.
async function withCache<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>) {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open("mibo-page-cache", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("pages");
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction("pages", mode);
      tx.oncomplete = () => resolve(req.result);
      tx.onabort = () => reject(tx.error);
      const req = action(tx.objectStore("pages"));
    });
  } finally {
    db.close();
  }
}
export const desktopCache: AssetCache = {
  async sha(text) {
    const data = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
    return Array.from(new Uint8Array(data), (b) => b.toString(16).padStart(2, "0")).join("");
  },
  async read(key) {
    return withCache("readonly", (store) => store.get(key));
  },
  async write(key, html) {
    await withCache("readwrite", (store) => store.put(html, key));
  },
};
export async function removeStale(scope: string, dir: PackageDirectory) {
  const keep = new Set(allPageKeys(scope, dir));
  await withCache("readwrite", (store) => {
    const keys = store.getAllKeys();
    keys.onsuccess = () => {
      for (const key of keys.result)
        if (typeof key === "string" && key.startsWith("[" + JSON.stringify(scope) + ",") && !keep.has(key))
          store.delete(key);
    };
    return keys;
  });
}
