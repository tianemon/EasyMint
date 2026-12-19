// Frame schema: https://github.com/larksuite/node-sdk/blob/main/ws-client/proto-buf/pbbp2.js
// Use the minimal wire reader, not full SDK codegen or a runtime .proto compiler.
// Keep uint64s lossless: a rounded LogID/SeqID makes an otherwise valid ACK unusable.
import { Reader, Writer } from "protobufjs/minimal";

export interface FeishuFrame {
  seqId: string;
  logId: string;
  service: number;
  method: number;
  headers: Map<string, string>;
  payload?: Uint8Array;
  encoding?: string;
  payloadType?: string;
  logIdNew?: string;
}

export function encodeFrame(frame: FeishuFrame): Uint8Array {
  const out = Writer.create().uint32(8).uint64(frame.seqId).uint32(16).uint64(frame.logId)
    .uint32(24).int32(frame.service).uint32(32).int32(frame.method);
  for (const [key, value] of frame.headers) {
    out.uint32(42).fork().uint32(10).string(key).uint32(18).string(value).ldelim();
  }
  if (frame.encoding != null) out.uint32(50).string(frame.encoding);
  if (frame.payloadType != null) out.uint32(58).string(frame.payloadType);
  if (frame.payload != null) out.uint32(66).bytes(frame.payload);
  if (frame.logIdNew != null) out.uint32(74).string(frame.logIdNew);
  return out.finish();
}

function parseHeader(header: Uint8Array): [string, string] {
  const r = Reader.create(header);
  let key = "", value = "";
  while (r.pos < r.len) {
    const tag = r.uint32();
    if (tag === 10) key = r.string();
    else if (tag === 18) value = r.string();
    else r.skipType(tag & 7);
  }
  if (!key || key.length > 128 || value.length > 4096) throw new Error("Invalid event header");
  return [key, value];
}

export function decodeFrame(bytes: Uint8Array): FeishuFrame {
  const r = Reader.create(bytes);
  const headers = new Map<string, string>();
  const frame: Partial<FeishuFrame> = { headers };
  while (r.pos < r.len) {
    const tag = r.uint32();
    switch (tag) {
      case 8: frame.seqId = r.uint64().toString(); break;
      case 16: frame.logId = r.uint64().toString(); break;
      case 24: frame.service = r.int32(); break;
      case 32: frame.method = r.int32(); break;
      case 42:
        if (headers.size >= 128) throw new Error("Too many event headers");
        headers.set(...parseHeader(r.bytes()));
        break;
      case 50: frame.encoding = r.string(); break;
      case 58: frame.payloadType = r.string(); break;
      case 66: frame.payload = r.bytes(); break;
      case 74: frame.logIdNew = r.string(); break;
      default: r.skipType(tag & 7);
    }
  }
  if (frame.seqId == null || frame.logId == null || frame.method == null || frame.service == null) {
    throw new Error("Incomplete event frame");
  }
  return frame as FeishuFrame;
}

// Each connection has its own fragment set. Bound the number, bytes and lifetime
// even for missing, duplicate, conflicting or out-of-order transport fragments.
export class FeishuFragments {
  private readonly pending = new Map<string, { parts: Map<number, Uint8Array>; count: number; bytes: number; at: number }>();

  join({ headers, payload }: FeishuFrame): Uint8Array | undefined {
    if (!payload) return;
    const now = Date.now();
    for (const [key, group] of this.pending) {
      if (now - group.at > 10_000) this.pending.delete(key);
    }
    const count = Number(headers.get("sum") ?? 1), index = Number(headers.get("seq") ?? 0);
    if (!Number.isInteger(count) || count < 1 || count > 64 || !Number.isInteger(index) || index < 0 || index >= count) return;
    if (count === 1) return payload;
    const id = headers.get("message_id");
    if (!id) return;
    let group = this.pending.get(id);
    if (!group) {
      if (this.pending.size >= 16) return;
      group = { parts: new Map(), count, bytes: 0, at: now };
      this.pending.set(id, group);
    }
    if (count !== group.count || group.parts.has(index)) return;
    group.bytes += payload.length;
    if (group.bytes > 1024 * 1024) { this.pending.delete(id); return; }
    group.parts.set(index, Uint8Array.from(payload));
    if (group.parts.size !== count) return;
    this.pending.delete(id);
    return Buffer.concat(Array.from({ length: count }, (_, i) => group.parts.get(i)!));
  }
}
