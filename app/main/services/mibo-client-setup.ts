import { z } from "zod";
import { miboProtocol, miBoPairingInput, type MiBoConnection } from "../../shared/mibo-runtime";
import { readMiBoDesktopSettings, saveMiBoDesktopSettings } from "./mibo-desktop-settings";
import { miBoDeviceGrants } from "./mibo-device-grants";
import { connectMiBoInvitation, miBoFingerprint, parseMiBoAddress, rpcRequest, unlinkMiBoConnection } from "./mibo-link";
import { lockConfigDirectory } from "./native-config-storage";
const grant = z.object({ instanceId: z.uuid(), enabled: z.boolean() }).strict();
const status = z.object({ instanceId: z.uuid(), protocol: z.number() });

async function verify(target: MiBoConnection) {
  const service = status.parse(await rpcRequest(target.url, "/status", target.credential, undefined, target.certificate));
  if (service.instanceId !== target.instanceId || service.protocol !== miboProtocol) throw new Error("MiBo 实例或协议版本不匹配。");
}

export async function pairMiBoDesktopClient(home: string, raw: unknown) {
  const input = miBoPairingInput.parse(raw);
  const url = parseMiBoAddress(input.url).origin;
  const previous = readMiBoDesktopSettings(home, true);
  if (!previous.enabled) throw new Error("此设备的 MiBo 已关闭，请先启用。");
  if (previous.target) {
    const target = previous.target;
    if (target.mode !== "remote" || parseMiBoAddress(target.url).origin !== url || (input.instanceId && target.instanceId !== input.instanceId) ||
      (input.fingerprint && (!target.certificate || miBoFingerprint(target.certificate) !== input.fingerprint.replaceAll(":", "").toLowerCase()))) {
      throw new Error("此设备已配置另一条 MiBo 连接。");
    }
    await verify(target);
    return { paired: true, instanceId: target.instanceId, deviceId: target.deviceId, url };
  }

  const target = await connectMiBoInvitation(input);
  try {
    await verify(target);
    const release = lockConfigDirectory(home);
    try {
      const current = readMiBoDesktopSettings(home, true);
      if (!current.enabled || current.target) throw new Error("该设备的 MiBo 连接设置在配对期间发生变化。");
      saveMiBoDesktopSettings(home, { enabled: true, target: { ...target, mode: "remote" } });
    } finally {
      release();
    }
  } catch (error) {
    await unlinkMiBoConnection(target).catch(() => {});
    throw error;
  }
  return { paired: true, instanceId: target.instanceId, deviceId: target.deviceId, url };
}

export async function grantMiBoDesktopProject(home: string, raw: unknown) {
  const input = grant.parse(raw);
  const settings = readMiBoDesktopSettings(home, true);
  const target = settings.target;
  if (!settings.enabled || target?.mode !== "remote" || target.instanceId !== input.instanceId) {
    throw new Error("请先核对本机配对的 MiBo 实例。");
  }
  if (input.enabled) await verify(target);
  const current = readMiBoDesktopSettings(home, true);
  if (!current.enabled || current.target?.mode !== "remote" || current.target.deviceId !== target.deviceId ||
    current.target.instanceId !== target.instanceId) throw new Error("执行授权前，设备的 MiBo 连接已变化。");
  const grants = miBoDeviceGrants(home, target.instanceId, target.deviceId);
  grants.change(input.enabled);
  return { instanceId: target.instanceId, enabled: input.enabled };
}
