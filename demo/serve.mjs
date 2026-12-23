import { createServer } from "node:http";
import { realpathSync, createReadStream, statSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
const types = {
  ".css": "text/css",
  ".html": "text/html",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".glb": "model/gltf-binary",
  ".woff2": "font/woff2",
  ".wav": "audio/wav",
  ".mp4": "video/mp4",
  ".vtt": "text/vtt",
};
export async function preview(port = 0) {
  const root = realpathSync(path.resolve(import.meta.dirname, "../docs"));
  const server = createServer((req, res) => {
    try {
      if (!["GET", "HEAD"].includes(req.method))
        return res.writeHead(405).end();
      let name = decodeURIComponent(
        new URL(req.url, "http://localhost/").pathname,
      );
      if (name === "/favicon.ico") name = "/assets/icon.png";
      const file = realpathSync(
        path.join(root, name.endsWith("/") ? name + "index.html" : name),
      );
      if (!file.startsWith(root + path.sep)) return res.writeHead(403).end();
      const stat = statSync(file);
      if (!stat.isFile()) return res.writeHead(404).end();
      let start = 0,
        end = stat.size - 1;
      const headers = {
        "content-type": types[path.extname(file)] || "application/octet-stream",
        "accept-ranges": "bytes",
        "cache-control": "no-store",
      };
      const match = req.headers.range?.match(/^bytes=(\d+)-(\d*)$/);
      if (match) {
        start = Number(match[1]);
        if (match[2]) end = Math.min(end, Number(match[2]));
        if (start > end)
          return res
            .writeHead(416, { "content-range": "bytes */" + stat.size })
            .end();
        headers["content-range"] = `bytes ${start}-${end}/${stat.size}`;
      }
      res.writeHead(match ? 206 : 200, {
        ...headers,
        "content-length": end - start + 1,
      });
      if (req.method === "HEAD") return res.end();
      const stream = createReadStream(file, { start, end });
      res.on("close", () => stream.destroy());
      stream.on("error", () => res.destroy()).pipe(res);
    } catch {
      res.writeHead(404).end();
    }
  });
  await new Promise((yes, no) =>
    server.on("error", no).listen(port, "127.0.0.1", yes),
  );
  return {
    url: "http://127.0.0.1:" + server.address().port + "/",
    close() {
      server.close();
      server.closeAllConnections();
    },
  };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  console.log((await preview(Number(process.env.PORT || 8794))).url);
