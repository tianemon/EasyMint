import path from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { atomicWrite, lockConfigDirectory, readText } from "./native-config-storage";


const projectManagement = z.object({ deviceId: z.uuid(), manageProjects: z.boolean(),
  commands: z.literal(true).optional(), documentGrant: z.uuid().optional(),
  ordinaryFiles: z.object({generation:z.uuid(),folders:z.array(z.object({cwd:z.string(),directoryId:z.string()})).max(16)}).optional() }).strict();

export function miBoDeviceGrants(home: string, instanceId: string, deviceId: string) {
  const directory = path.join(home, "mibo-devices", z.uuid().parse(instanceId));
  const file = path.join(directory, "grants.json");
  function record():z.infer<typeof projectManagement> {
    const text = readText(file);
    if(text!==null) try {
      const result = projectManagement.safeParse(JSON.parse(text));
      if(result.success && result.data.deviceId===deviceId) return result.data;
    } catch { /* Treat corrupted or legacy per-project grants as unapproved. */ }
    return {deviceId,manageProjects:false};
  }
  function update(fn:(r:ReturnType<typeof record>)=>ReturnType<typeof record>) {
    const release=lockConfigDirectory(directory);
    try { atomicWrite(file,JSON.stringify(fn(record()))); } finally {release();}
  }
  // Old project / folder consent cannot silently authorize a terminal. Keep folder
  // identities dormant, and rotate references on every computer grant change.
  function changeDevice(enabled: boolean) {
    update(r => ({
      ...r, commands: enabled ? true : undefined,
      documentGrant: enabled ? randomUUID() : undefined,
      ordinaryFiles: {generation:randomUUID(), folders:r.ordinaryFiles?.folders ?? []},
    }));
  }
  function fileGrant() {
    const r = record();
    return r.commands ? r.ordinaryFiles : undefined;
  }
  return {directory, changeDevice, commands:()=>record().commands === true,
    read:()=>record().manageProjects, change:(enabled:boolean)=>update(r=>({...r,manageProjects:enabled})),
    documentGrant: () => {const r=record();return r.commands ? r.documentGrant : undefined;},
    readFiles:()=>!!fileGrant(), fileFolders:()=>record().ordinaryFiles?.folders.map(f=>f.cwd)??[], fileGrant};
}
