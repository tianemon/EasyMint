import type { BotHost } from "../mintbot-lifecycle";
import type { MiBoDeviceDirectory } from "../mibo-modules";
import type { PluginSettings } from "../../../shared/mibo-plugins";
import { pluginRequest, type PluginLoading } from "../mibo-agents/loading";
import type { PackageRuntime } from "./runtime";

export function registerPluginHandlers(
  host: Pick<BotHost, "handle" | "cycle" | "active">,
  ctx: {
    packages: Pick<PackageRuntime, "request">;
    devices?: Pick<MiBoDeviceDirectory, "get">;
    quitting: () => boolean;
    chatClient: (e: Electron.IpcMainInvokeEvent) => void;
    inspect: (clientId: string) => Promise<PluginSettings | undefined>;
    loading: Pick<PluginLoading, "update">;
    changed: () => void;
  },
) {
  const { packages, chatClient, devices } = ctx;
  function bindClient(event: Electron.IpcMainInvokeEvent) {
    const cycle = host.cycle();
    const clientId = (event as { miboClientId?: string }).miboClientId;
    const check = () => {
      chatClient(event);
      if (!host.active() || ctx.quitting() || cycle !== host.cycle()) throw Error("当前主机已变化。");
    };
    return { clientId, check };
  }
  host.handle("mintbot:plugin-runtime", async (event, raw: unknown) => {
    const { clientId, check } = bindClient(event);
    const manage = () => {
      check();
      if (devices && (!clientId || !devices.get(clientId)?.access?.manage)) throw Error("需要管理设备权限。");
    };
    return packages.request(raw, { check, manage }, clientId ?? "desktop");
  });
  host.handle("mintbot:plugins", async (event, raw: unknown) => {
    const { clientId, check } = bindClient(event);
    const checkManager = () => {
      check();
      if (!clientId || !devices?.get(clientId)?.access?.manage) throw Error("需要当前管理设备授权。");
      return clientId;
    };
    const owner = checkManager();
    const req = pluginRequest.parse(raw);
    const checked = (result: PluginSettings | undefined) => {
      // Revalidate after each asynchronous snapshot, immediately before use.
      checkManager();
      if (!result) throw Error("无法读取插件清单。");
      return result;
    };
    const prior = checked(await ctx.inspect(owner));
    if (!req.change) return prior;
    ctx.loading.update(req, prior.groups);
    ctx.changed();
    checkManager();
    return checked(await ctx.inspect(owner));
  });
}
