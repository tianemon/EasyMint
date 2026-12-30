import { z } from "zod";
import type { Store } from "../store";
import { readCache } from "../session-cache";
import { cardSubmission } from "../../../shared/card-submission";
import { cardRequest } from "./cards";
import { projectPlugins } from "./host";

// No package management, raw plugin calls, paths or client-authored messages.
const submit = z.strictObject({
  action: z.literal("submit"),
  uiId: z.uuid(),
  revision: z.int().positive(),
  version: z.int().nonnegative(),
  path: z.array(z.int().nonnegative()),
});

export async function remoteCard(
  store: Store,
  root: string,
  session: string,
  raw: unknown,
  check: () => void,
  send: (text: string, verify: () => void) => Promise<void>,
  signal?: AbortSignal,
) {
  const request = z.union([cardRequest, submit]).parse(raw);
  check();
  const host = projectPlugins(store, root);
  const current = () => {
    check();
    host.check();
    const card = host.cards.read(session, request);
    if ("version" in request && request.version !== card.version) throw Error("卡片内容已变化，请刷新");
    return card;
  };
  if (request.action === "submit") {
    const text = cardSubmission(current(), request.path);
    await send(text, () => {
      if (cardSubmission(current(), request.path) !== text) throw Error("卡片内容已变化，请刷新");
    });
    return { submitted: true };
  }
  return host.request(
    request,
    {
      signal,
      check,
      manage() {
        check();
        if (readCache(session)?.permissionMode !== "full") throw Error("插件操作需要此会话的完全访问权限");
      },
    },
    session,
  );
}
