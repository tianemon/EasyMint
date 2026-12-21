/** 通道只解析所需字段；网络、网关和业务错误不得捎带 URL、授权码或响应正文。 */
export type Packet = Record<string, unknown>;

export function packet(value: unknown): Packet {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Packet : {};
}

export function string(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

const MAX_RESPONSE = 2 * 1024 * 1024;

export async function request(
  url: string, signal: AbortSignal, headers: Record<string, string>, body?: Packet, timeout = 15_000,
  acceptRejection?: (status: number, receipt: Packet) => boolean,
): Promise<Packet> {
  signal.throwIfAborted();
  const deadline = AbortSignal.timeout(timeout);
  let transient = true;
  try {
    const response = await fetch(url, {
      method: body ? "POST" : "GET",
      headers: body ? { ...headers, "Content-Type": "application/json" } : headers,
      body: body ? JSON.stringify(body) : undefined,
      redirect: "error", signal: AbortSignal.any([signal, deadline]),
    });
    // Only opt-in adapters may inspect a bounded definitive 400/403 rejection.
    // A timeout, unknown failure or an unrelated caller still gets a sanitized error.
    const inspectRejection=!!acceptRejection && (response.status===400 || response.status===403);
    if ((!response.ok && !inspectRejection) || !response.body) {
      transient = response.status >= 500 || response.status === 408 || response.status === 429;
      await response.body?.cancel();
      throw new Error("HTTP");
    }
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > MAX_RESPONSE) {
        transient = false;
        await reader.cancel();
        throw new Error("SIZE");
      }
      chunks.push(value);
    }
    signal.throwIfAborted();
    transient = false;
    // 微信 ID 可能是未加引号的 uint64，转成普通 JS number 会把两条消息合并。
    const result = JSON.parse(Buffer.concat(chunks, size).toString("utf8"),
      (key: string, value: unknown, context?: { source?: string }) => {
        if ((key === "message_id" || key === "msg_id" || key === "svr_id") && typeof value === "number") {
          if (context?.source && /^\d+$/u.test(context.source)) return context.source;
          return Number.isSafeInteger(value) ? String(value) : undefined;
        }
        return value;
      });
    if (!result || typeof result !== "object" || Array.isArray(result)) throw new Error("FORMAT");
    if(inspectRejection && !acceptRejection?.(response.status,result))throw new Error("HTTP");
    return result;
  } catch {
    signal.throwIfAborted();
    if (deadline.aborted) throw new Error("CHANNEL_TIMEOUT");
    throw new Error(transient ? "CHANNEL_UNAVAILABLE" : "CHANNEL_REQUEST_FAILED");
  }
}
