import WebSocket from "ws";
import { ChannelSupersededError, type ChannelMessage, type ChannelOptions } from "./types";
import { packet as object, string } from "./enterprise-http";

export function parseObject(value: string): Record<string, unknown> {
  try { return object(JSON.parse(value)); } catch { return {}; }
}

export function gateway(raw: unknown, domain: string): URL {
  const url = new URL(string(raw));
  if (url.protocol !== "wss:" || url.port || url.username || url.password || !url.hostname.endsWith("." + domain)) {
    throw new Error("Invalid platform gateway");
  }
  return url;
}

export function cachedToken(issue: () => Promise<{ token: string; seconds: number }>): () => Promise<string> {
  let cached: { value: string; expires: number } | undefined;
  let pending: Promise<string> | undefined;
  return () => {
    if (cached && cached.expires > Date.now()) return Promise.resolve(cached.value);
    pending ??= issue().then(({ token, seconds }) => {
      if (!token) throw new Error("Token request failed");
      const lifetime = Number.isFinite(seconds) ? Math.min(7200, seconds) : 0;
      cached = { value: token, expires: Date.now() + Math.max(0, lifetime - 60) * 1000 };
      return token;
    }).finally(() => { pending = undefined; });
    return pending;
  };
}

interface Protocol {
  open?(): void;
  message(data: Buffer): void;
  heartbeat(): number;
  cleanup?(): void;
}

export interface Connection {
  ready(): void;
  fail(reason?: ChannelSupersededError): void;
  send(data: object | Uint8Array, afterSend?: () => void): void;
  ping(): void;
  receive(message: ChannelMessage): void;
}

/** Only one generation of one socket lives here. Backoff and restarts belong to the host. */
export function connect(
  options: ChannelOptions, url: URL, create: (io: Connection) => Protocol,
): Promise<void> {
  const { signal } = options;
  if (signal.aborted) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const socket = new WebSocket(url, { handshakeTimeout: 15_000, maxPayload: 1024 * 1024, followRedirects: false });
    let closed = false, connected = false;
    let terminalError: ChannelSupersededError | undefined;
    let heartbeat: ReturnType<typeof setTimeout> | undefined;
    let watchdog: ReturnType<typeof setTimeout> | undefined;

    const finish = () => {
      if (closed) return;
      closed = true;
      clearTimeout(heartbeat);
      clearTimeout(watchdog);
      signal.removeEventListener("abort", finish);
      protocol.cleanup?.();
      // Leave the error listener in place: ws emits an asynchronous error if aborted mid-handshake.
      socket.terminate();
      if (signal.aborted) resolve();
      else reject(terminalError ?? new Error("Platform connection closed"));
    };
    const healthy = () => {
      if (connected) clearTimeout(watchdog);
    };
    const pulse = () => {
      if (closed || !connected) return;
      try {
        const interval = protocol.heartbeat();
        if (interval > 0 && !closed) {
          watchdog = setTimeout(finish, Math.min(15_000, interval));
          heartbeat = setTimeout(pulse, interval);
        }
      } catch { finish(); }
    };
    const protocol = create({
      fail(reason) {
        terminalError = reason;
        finish();
      },
      ready() {
        if (closed || connected) return;
        connected = true;
        clearTimeout(watchdog);
        options.status("connected");
        pulse();
      },
      ping() { socket.ping(); },
      send(data, afterSend) {
        if (closed || socket.readyState !== WebSocket.OPEN || socket.bufferedAmount > 1024 * 1024) {
          throw new Error("Platform socket unavailable");
        }
        socket.send(data instanceof Uint8Array ? data : JSON.stringify(data), error => {
          if (error) finish();
          else afterSend?.();
        });
      },
      receive(message) {
        if (!connected || closed || signal.aborted || (!message.text && !message.images?.length && !message.files?.length) || !message.externalId || !message.senderId || !message.peerId) return;
        // Transport ACKs acknowledge the message, never the business result. A slow
        // model must not postpone protocol ACKs or cause a second model invocation.
        void options.receive(message).catch(() => {
          if (!closed) options.status("error", "消息处理失败");
        });
      },
    });

    signal.addEventListener("abort", finish, { once: true });
    socket.on("close", finish);
    socket.on("error", finish);
    socket.on("pong", healthy);
    socket.on("open", () => {
      if (closed) return;
      watchdog = setTimeout(finish, 15_000);
      try { protocol.open?.(); } catch { finish(); }
    });
    socket.on("message", raw => {
      if (closed) return;
      healthy();
      try {
        protocol.message(Array.isArray(raw) ? Buffer.concat(raw) : Buffer.isBuffer(raw) ? raw : Buffer.from(raw));
      } catch { finish(); }
    });
  });
}

/** Redact transport failures, including synchronous URL/WS errors that may carry a signed ticket. */
export function run(start: (options: ChannelOptions) => Promise<void>): (options: ChannelOptions) => Promise<void> {
  return async options => {
    if (options.signal.aborted) return;
    options.status("connecting");
    try { await start(options); }
    catch (error) {
      if (options.signal.aborted) return;
      if (error instanceof ChannelSupersededError) throw error;
      throw new Error("无法连接平台，请检查凭据、机器人设置和网络");
    }
  };
}
