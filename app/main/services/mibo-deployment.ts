import { readFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { miBoSshHostSchema } from "./mibo-ssh";
import { atomicWrite } from "./native-config-storage";

const manifest = z.object({
  id: z.uuid(),
  server: miBoSshHostSchema,
  version: z.string(),
  state: z.enum(["running", "installed", "connected", "failed", "interrupted"]),
  address: z.string().optional(),
  certificate: z.string().optional(),
  instanceId: z.uuid().optional(),
  lingering: z.boolean().optional(),
  cleanup: z.string().optional(),
  error: z.string().optional(),
});

export type MiBoDeployment = z.infer<typeof manifest>;
const deploymentFile = (home: string) => path.join(home, "mibo-deployment.json");

export function readMiBoDeployment(home: string): MiBoDeployment | undefined {
  try {
    const record = manifest.parse(JSON.parse(readFileSync(deploymentFile(home), "utf8")));
    if (record.state === "running") {
      return { ...record, state: "interrupted", error: "EasyMint 已重启。请核对目标机上的服务，再继续这次部署。" };
    }
    return record;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.warn("[mibo] 无法读取部署记录");
  }
}

export function saveMiBoDeployment(home: string, value: MiBoDeployment) {
  atomicWrite(deploymentFile(home), JSON.stringify(manifest.parse(value)));
}
