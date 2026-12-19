import path from "node:path";
import { Worker } from "node:worker_threads";

let running = false;

/** Accept only PNG pixels from the local settings picker; never paths, remote URLs or host RPC. */
export async function recognizeConnectionImage(data: unknown) {
  if (running || !(data instanceof ArrayBuffer) || data.byteLength < 32 || data.byteLength > 12 * 1024 * 1024) return null;
  const header = new DataView(data);
  const width = header.getUint32(16), height = header.getUint32(20);
  if (header.getUint32(0) !== 0x89504e47 || header.getUint32(4) !== 0x0d0a1a0a || header.getUint32(12) !== 0x49484452
    || !width || !height || width > 5000 || height > 5000 || width * height > 6_000_000) return null;
  running = true;
  let worker: Worker | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const file = path.join(__dirname, "connection-ocr", "worker.cjs").replace(/app\.asar([\\/])/, "app.asar.unpacked$1");
    const job = worker = new Worker(file, { workerData: data, transferList: [data], stdout: true, stderr: true });
    return await new Promise<unknown>(resolve => {
      timer = setTimeout(() => resolve(null), 15000);
      job.once("message", resolve);
      job.once("error", () => resolve(null));
      job.once("exit", () => resolve(null));
    });
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    running = false;
    await worker?.terminate().catch(() => {});
  }
}
