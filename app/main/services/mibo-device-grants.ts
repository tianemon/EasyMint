import path from "node:path";
import { z } from "zod";
import { atomicWrite, lockConfigDirectory, readText } from "./native-config-storage";

const projectManagement = z.object({ deviceId: z.uuid(), manageProjects: z.boolean() }).strict();

export function miBoDeviceGrants(home: string, instanceId: string, deviceId: string) {
  const directory = path.join(home, "mibo-devices", z.uuid().parse(instanceId));
  const file = path.join(directory, "grants.json");
  function read() {
    const text = readText(file);
    if (text === null) return false;
    // A prior grant for a single project cannot authorize all registered projects.
    try {
      const record = projectManagement.safeParse(JSON.parse(text));
      return record.success && record.data.deviceId === deviceId && record.data.manageProjects;
    } catch { return false; }
  }
  function change(enabled: boolean) {
    const release = lockConfigDirectory(directory);
    try { atomicWrite(file, JSON.stringify({ deviceId, manageProjects: enabled })); }
    finally { release(); }
  }
  return { directory, read, change };
}
