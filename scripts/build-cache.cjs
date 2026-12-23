// DEV only. Receipts hold hashes, not copies of the binaries. A clean release
// always rebuilds. A missing, corrupt or replaced output never counts as a hit.
const fs = require("node:fs");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");

function digest(...parts) {
  const hash = createHash("sha256");
  for (const part of parts) {
    const bytes = Buffer.isBuffer(part) ? part : Buffer.from(JSON.stringify(part));
    hash.update(String(bytes.length) + ":").update(bytes);
  }
  return hash.digest("hex");
}
function filesHash(files) {
  const hash = createHash("sha256");
  for (const file of files) hash.update(digest(file, fs.readFileSync(file)));
  return hash.digest("hex");
}

// Track the graph discovered by esbuild instead of duplicating the worker's
// imports here. Include package metadata that controls entry point resolution.
function graphHash(meta) {
  if (!meta) return null;
  const files = new Set(Object.keys(meta.inputs).map((file) => path.resolve(__dirname, "..", file)));
  for (const file of [...files]) {
    for (let folder = path.dirname(file); folder !== path.dirname(folder); folder = path.dirname(folder)) {
      const manifest = path.join(folder, "package.json");
      if (fs.existsSync(manifest)) {
        files.add(manifest);
        break;
      }
    }
  }
  return filesHash([...files]);
}

function createCache(dir, fresh = false) {
  const schema = filesHash([__filename, path.join(__dirname, "build.cjs")]);
  return async function reuse(name, inputs, outputs, build) {
    const receipt = path.join(dir, name + ".json");
    const key = digest(schema, inputs);
    if (!fresh)
      try {
        const previous = JSON.parse(fs.readFileSync(receipt, "utf8"));
        if (
          previous?.key === key &&
          previous.outputs === filesHash(outputs) &&
          previous.graph === graphHash(previous.meta)
        ) {
          return { cached: true, metafile: previous.meta };
        }
      } catch {
        /* First run, incomplete receipt or missing output. */
      }
    const result = await build();
    const tmp = receipt + "." + randomUUID();
    const meta = result?.metafile;
    const outputsHash = filesHash(outputs);
    try {
      const record = { key, outputs: outputsHash, meta, graph: graphHash(meta) };
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(tmp, JSON.stringify(record));
      fs.renameSync(tmp, receipt);
    } catch (error) {
      console.warn("[build] 缓存记录写入失败，下次将重新构建：", error.message);
    } finally {
      fs.rmSync(tmp, { force: true });
    }
    return { cached: false, metafile: meta };
  };
}
module.exports = { createCache, filesHash };
