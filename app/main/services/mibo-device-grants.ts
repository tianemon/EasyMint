import path from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { atomicWrite, lockConfigDirectory, readText } from "./native-config-storage";
import { validateOrdinaryFolder } from "./mibo-ordinary-files";

const projectManagement = z.object({ deviceId: z.uuid(), manageProjects: z.boolean(),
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
  function changeFiles(enabled:boolean,folders?:string[]) {
    const validate=folders===undefined?undefined:z.array(z.string()).max(16).parse(folders).map(validateOrdinaryFolder);
    update(r=>({...r,ordinaryFiles:enabled?{generation:randomUUID(),folders:validate??r.ordinaryFiles?.folders??[]}:undefined}));
  }
  return {directory, read:()=>record().manageProjects, change:(enabled:boolean)=>update(r=>({...r,manageProjects:enabled})),
    readFiles:()=>!!record().ordinaryFiles,fileFolders:()=>record().ordinaryFiles?.folders.map(f=>f.cwd)??[],
    fileGrant:()=>record().ordinaryFiles,changeFiles};
}
