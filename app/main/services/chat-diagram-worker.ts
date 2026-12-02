import { parentPort, workerData } from "node:worker_threads";
import { renderArchitecture } from "./chat-diagram-renderer";
try {
  parentPort?.postMessage(renderArchitecture(String(workerData)));
} catch (e) {
  parentPort?.postMessage({ error: e instanceof Error ? e.message : String(e) });
}
