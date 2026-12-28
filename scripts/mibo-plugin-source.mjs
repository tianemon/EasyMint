import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

// Source projects have an explicit root. Skip editor state, dependencies,
// private dotfiles and previous exports. Never follow symlinks.
export function sourceDirectory(root) {
  const files = Object.create(null);
  let manifest;
  function read(prefix = "") {
    for (const item of readdirSync(join(root, prefix), { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name, "en"),
    )) {
      if (item.name.startsWith(".") || item.name === "node_modules" || item.name.endsWith(".mibo.json")) continue;
      const key = prefix + item.name;
      if (item.isDirectory()) {
        read(key + "/");
        continue;
      }
      if (!item.isFile()) throw Error("Only regular plugin files can be packed: " + key);
      const data = new TextDecoder("utf-8", { fatal: true }).decode(readFileSync(join(root, key)));
      if (key === "manifest.json") manifest = JSON.parse(data);
      else files[key] = data;
    }
  }
  read();
  if (!manifest) throw Error("Missing manifest.json in " + root);
  return { manifest, files };
}
