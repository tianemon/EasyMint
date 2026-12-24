import { localPages } from "./replica";
import { useEffect, useMemo } from "react";
import { PaperClient } from "@shared/paper/client";
import type { MintBotApi } from "@shared/mintbot";
import type { MiBoLinkStatus } from "@shared/mibo-runtime";

export function useDesktopPapers(
  api: MintBotApi,
  link: MiBoLinkStatus | undefined,
  generation: string | undefined,
  version: number | undefined,
  change?: string,
) {
  const instance = link?.instanceId,
    device = link?.deviceId;
  const online = (link?.state === "connected" || link?.state === "needs-model") && version === 1;
  const binding = useMemo(() => {
    if (!instance || !api.paper || typeof indexedDB === "undefined") return;
    const scope = instance + "-" + (device ?? "embedded");
    const channel: { active?: BroadcastChannel } = {};
    const client = new PaperClient(
      localPages(scope),
      () => crypto.randomUUID(),
      () => channel.active?.postMessage("changed"),
    );
    return { scope, channel, client, instance, device };
  }, [api, instance, device]);
  useEffect(() => {
    if (!binding) return;
    const refresh = () => binding.client.refreshLocal();
    const channel = new BroadcastChannel("mibo-pages-" + binding.scope);
    binding.channel.active = channel;
    channel.addEventListener("message", refresh);
    return () => {
      channel.close();
      binding.channel.active = undefined;
    };
  }, [binding]);
  useEffect(() => {
    if (!binding) return;
    const { client, instance, device } = binding;
    client.connect(online ? (q) => api.paper!(q, instance, device) : undefined, generation ?? "");
    const refresh = () => client.requestSync(120);
    window.addEventListener("focus", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      client.connect(undefined, "");
    };
  }, [binding, online, api, generation]);
  useEffect(() => {
    if (change && online) binding?.client.requestSync(120);
  }, [binding, online, change]);
  return binding?.client;
}
