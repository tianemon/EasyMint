import path from "node:path";
import { existsSync } from "node:fs";
import { Worker } from "node:worker_threads";
import { readFile, stat, writeFile } from "node:fs/promises";

export interface RenderedDiagram {
  svg: string;
  summary: string;
}
/** Layout runs off the Electron UI thread and never evaluates user-supplied scripts. */
const recentlyRendered = new Map<string, Promise<RenderedDiagram>>();
export async function renderChatDiagram(source: string): Promise<RenderedDiagram> {
  if (typeof source !== "string" || source.length > 32000) throw new Error("Diagram source is too large");
  const cached = recentlyRendered.get(source);
  if (cached) return cached;
  const pending = renderInWorker(source);
  if (recentlyRendered.size >= 16) recentlyRendered.delete(recentlyRendered.keys().next().value!);
  recentlyRendered.set(source, pending);
  try {
    return await pending;
  } catch (error) {
    if (recentlyRendered.get(source) === pending) recentlyRendered.delete(source);
    throw error;
  }
}
async function renderInWorker(source: string): Promise<RenderedDiagram> {
  const bundled = path.join(__dirname, "chat-diagram-worker.cjs");
  const unpacked = bundled.replace(/app\.asar([\\/])/, "app.asar.unpacked$1");
  const worker = new Worker(existsSync(unpacked) ? unpacked : bundled, { workerData: source });
  try {
    return await new Promise<RenderedDiagram>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Diagram layout timed out")), 10000);
      worker.once("message", (value) => {
        clearTimeout(timer);
        if (value.error) reject(new Error(value.error));
        else resolve(value);
      });
      worker.once("error", (e) => {
        clearTimeout(timer);
        reject(e);
      });
      worker.once("exit", () => {
        clearTimeout(timer);
        reject(new Error("Diagram worker stopped"));
      });
    });
  } finally {
    await worker.terminate();
  }
}
export async function saveDiagramPreview(file: string): Promise<void> {
  if ((await stat(file)).size > 128000) throw new Error("Diagram source is too large");
  const diagram = await renderChatDiagram(await readFile(file, "utf8"));
  await writeFile(path.join(path.dirname(file), "diagram.svg"), diagram.svg);
  await writeFile(path.join(path.dirname(file), "description.txt"), diagram.summary);
}
