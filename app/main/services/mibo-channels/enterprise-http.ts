export function packet(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export function string(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** Never follow redirects with a token, read unbounded data or expose signed URLs in errors. */
export async function request(
  url: string, signal: AbortSignal, headers: Record<string, string>, body?: object, timeout = 15_000, acceptedErrorStatus?: 400,
): Promise<Record<string, unknown>> {
  try {
    signal.throwIfAborted();
    const form=body instanceof FormData;
    const res = await fetch(url, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)]),
      method: body ? "POST" : "GET",
      headers: { Accept: "application/json", ...(!form?{"Content-Type":"application/json"}:{}), ...headers },
      body: form ? body : body ? JSON.stringify(body) : undefined,
      redirect: "error",
    });
    if ((!res.ok && res.status !== acceptedErrorStatus) || !res.body) { await res.body?.cancel(); throw new Error(); }
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 1024 * 1024) { await reader.cancel(); throw new Error(); }
      chunks.push(value);
    }
    signal.throwIfAborted();
    const result=packet(JSON.parse(Buffer.concat(chunks, size).toString("utf8")));
    if(!res.ok&&(!Number.isInteger(result.code)||result.code===0))throw new Error();
    return result;
  } catch {
    throw new Error("Platform request failed");
  }
}
