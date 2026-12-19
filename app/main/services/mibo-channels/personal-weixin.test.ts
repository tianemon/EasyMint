import { createCipheriv } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { weixin } from "./personal-weixin";
import { channelImageLimit, channelImageMaxBytes, type ChannelMessage } from "./types";

const web = vi.fn<typeof fetch>();
const cdn = "https://novac2c.cdn.weixin.qq.com/c2c/download";
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jX1cAAAAASUVORK5CYII=", "base64");
const key = Buffer.from("00112233445566778899aabbccddeeff", "hex");
const pngResponse = () => new Response(Uint8Array.from(png).buffer, { headers: { "Content-Type": "image/png" } });
function encrypted(body = png) {
  const enc = createCipheriv("aes-128-ecb", key, null);
  return new Response(Uint8Array.from(Buffer.concat([enc.update(body), enc.final()])).buffer);
}
const image = (media: Record<string, unknown>, aeskey?: string) => ({ type: 2, image_item: { media, aeskey } });
const text = (value: string) => ({ type: 1, text_item: { text: value } });
const incoming = (items: unknown[], extra?: Record<string, unknown>) => ({
  message_type: 1, from_user_id: "paired-sender@im.wechat", to_user_id: "bot@im.wechat",
  context_token: "private-route", message_id: "private-message-id", item_list: items, ...extra,
});
async function receive(updates: unknown[], onMessage: (msg: ChannelMessage, active: AbortSignal) => Promise<void>, raw = false) {
  const ctrl = new AbortController();
  const received = vi.fn(async (msg: ChannelMessage) => onMessage(msg, ctrl.signal));
  const cursor = vi.fn(() => ctrl.abort());
  const payload = JSON.stringify({ ret: 0, msgs: updates, get_updates_buf: "after" });
  web.mockResolvedValueOnce(new Response(raw ? payload.replace(/"UINT64_(\d+)"/gu,"$1") : payload));
  await weixin.start({ credentials: { botToken: "private-bot-token" }, signal: ctrl.signal, receive: received,
    saveCursor: cursor, status: () => {} });
  expect(cursor).toHaveBeenCalledExactlyOnceWith("after");
  return received;
}
beforeEach(() => { web.mockReset(); vi.stubGlobal("fetch", web); });
afterEach(() => vi.unstubAllGlobals());

it("hands image-only and captioned messages to authorization without downloading or echoing signed media details", async () => {
  const attachment = image({ full_url: cdn + "?secret", aes_key: "hidden-key" });
  const result = await receive([incoming([attachment]), incoming([text("请读图"), attachment], { message_id: "caption" })],
    async message => {
      expect(web).toHaveBeenCalledTimes(1);
      expect(message.images).toHaveLength(1);
      expect(JSON.stringify(message)).not.toMatch(/secret|hidden-key|cdn\.weixin/);
    });
  expect(result.mock.calls.map(([m]) => m.text)).toEqual(["", "请读图"]);
});

it("downloads the signed full URL without iLink credentials, keeps reply on the original route, and accepts plain bytes", async () => {
  await receive([incoming([image({ full_url: cdn + "?full=secret", encrypt_query_param: "ignored" })])], async (message, signal) => {
    web.mockResolvedValueOnce(pngResponse()).mockResolvedValueOnce(new Response('{"ret":0}'));
    await expect(message.images![0].load(signal)).resolves.toEqual(png);
    await message.reply("已收到");
  });
  expect(web.mock.calls[1][0]).toBe(cdn + "?full=secret");
  expect(web.mock.calls[1][1]).toMatchObject({ credentials: "omit", redirect: "error" });
  expect(web.mock.calls[1][1]).not.toHaveProperty("headers");
  expect(web.mock.calls[2][0]).toBe("https://ilinkai.weixin.qq.com/ilink/bot/sendmessage");
  expect(JSON.parse(String(web.mock.calls[2][1]?.body)).msg).toMatchObject({ to_user_id: "paired-sender@im.wechat", context_token: "private-route" });
});

it.each([
  [key.toString("hex"), "wrong-key"],
  [undefined, key.toString("base64")],
  [undefined, Buffer.from(key.toString("hex")).toString("base64")],
])("decrypts official AES variants, preferring image-item hex and URL-encoding the fallback query", async (hex, base64) => {
  await receive([incoming([text("看看"), image({ encrypt_query_param: "sig+/=?", aes_key: base64 }, hex)])], async (msg, signal) => {
    web.mockResolvedValueOnce(encrypted());
    await expect(msg.images![0].load(signal)).resolves.toEqual(png);
  });
  expect(web.mock.calls[1][0]).toBe(cdn + "?encrypted_query_param=sig%2B%2F%3D%3F");
});

it.each([
  image({}),
  image({ full_url: "https://cdn.weixin.qq.com.attacker.invalid/c2c", encrypt_query_param: "no-fallback" }),
  image({ full_url: "https://private-user:password@novac2c.cdn.weixin.qq.com/c2c" }),
  image({ full_url: "http://novac2c.cdn.weixin.qq.com/c2c" }),
  image({ full_url: cdn, aes_key: "secret-bad-key" }),
])("preserves an unreadable image marker and rejects malformed/foreign media without a download", async attachment => {
  await receive([incoming([attachment])], async (msg, signal) => {
    expect(msg.images).toHaveLength(1);
    await expect(msg.images![0].load(signal)).rejects.toThrow(/^WEIXIN_IMAGE_UNAVAILABLE$/u);
  });
  expect(web).toHaveBeenCalledTimes(1);
});

it("bounds streamed bytes, rejects redirects and invalid ciphertext, and respects cancellation", async () => {
  const attachment = image({ full_url: cdn + "?secret" });
  await receive([incoming([attachment, image({ full_url: cdn }, key.toString("hex"))])], async (msg, active) => {
    const reject = (ref = 0, signal = active) => expect(msg.images![ref].load(signal)).rejects.toThrow(/^WEIXIN_IMAGE_UNAVAILABLE$/u);
    const canceled = vi.fn();
    const overflowing = new Response(new ReadableStream<Uint8Array>({
      start(c) { c.enqueue(new Uint8Array(channelImageMaxBytes)); c.enqueue(new Uint8Array(1)); },
      cancel: canceled,
    }));
    web.mockResolvedValueOnce(overflowing).mockResolvedValueOnce(new Response(null, { status: 302, headers: { Location: "https://other.invalid/secret" } }))
      .mockResolvedValueOnce(new Response(new Uint8Array([1, 2, 3]).buffer));
    await reject(); expect(canceled).toHaveBeenCalledOnce();
    await reject();
    await reject(1);
    await reject(0, AbortSignal.abort());
    expect(web).toHaveBeenCalledTimes(4);
  });
});

it("caps the number of image references without accepting bot echoes, group events, or unrelated item types", async () => {
  const attachment = image({ full_url: cdn });
  const result = await receive([
    incoming(Array.from({ length: channelImageLimit + 2 }, (_, i) => image({ full_url: cdn + "?part=" + i }))),
    incoming([attachment], { message_type: 2 }),
    incoming([attachment], { group_id: "group" }),
    incoming([attachment], { to_user_id: "paired-sender@im.wechat" }),
    incoming([{ type: 4 }]),
  ], async msg => { expect(msg.images).toHaveLength(channelImageLimit); });
  expect(result).toHaveBeenCalledTimes(1);
  expect(web).toHaveBeenCalledTimes(1);
});

const quote = (ref_msg: Record<string, unknown>) => ({...text("请读引用图片"),ref_msg});

it("reads original quoted iLink image media, without walking nested message history", async () => {
  const attached = image({full_url:cdn+"?quoted"});
  const nested = {...attached,ref_msg:{message_item:image({full_url:cdn+"?not-this-one"})}};
  await receive([incoming([quote({message_item:nested}),attached])],async(msg, signal)=>{
    expect(msg.text).toBe("请读引用图片");
    expect(msg.images).toHaveLength(1);
    expect(web).toHaveBeenCalledTimes(1);
    web.mockResolvedValueOnce(pngResponse());
    await expect(msg.images![0].load(signal)).resolves.toEqual(png);
  });
  expect(web.mock.calls[1][0]).toBe(cdn+"?quoted");
});

it("matches exact lossless server IDs from the same sender only and only after the original image was authorized", async () => {
  const original = "UINT64_9223372036854775807", denied = "UINT64_9223372036854775806";
  const result = await receive([
    incoming([image({full_url:cdn+"?original"})],{message_id:original}),
    incoming([image({full_url:cdn+"?unresolved"})],{message_id:denied}),
    incoming([quote({svr_id:original})],{message_id:"other",from_user_id:"other-user"}),
    incoming([quote({svr_id:denied})],{message_id:"denied"}),
    incoming([quote({svr_id:original})],{message_id:"authorized"}),
  ], async (msg, signal)=>{
    if (msg.externalId === "9223372036854775807" || msg.externalId === "authorized") {
      web.mockResolvedValueOnce(pngResponse());
      expect(msg.images).toHaveLength(1);
      await expect(msg.images![0].load(signal)).resolves.toEqual(png);
    }
    if (msg.text && msg.externalId !== "authorized") expect(msg.images).toBeUndefined();
  },true);
  expect(result.mock.calls.map(([msg])=>msg.externalId)).toContain("9223372036854775806");
  expect(web.mock.calls.slice(1).map(([url])=>url)).toEqual([cdn+"?original",cdn+"?original"]);
});

it("reports a known quoted image without media, but does not treat an unknown or text quote as an image", async () => {
  await receive([
    incoming([quote({message_item:{type:2},svr_id:"missing"})]),
    incoming([quote({message_item:{type:1,text_item:{text:"captured plain text"}},svr_id:"missing-text"})]),
    incoming([quote({svr_id:"unknown", title:"[图片]"})]),
  ],async(msg,signal)=>{
    if (msg.images?.length) await expect(msg.images[0].load(signal)).rejects.toThrow(/^WEIXIN_IMAGE_UNAVAILABLE$/u);
  }).then(received=>{
    expect(received.mock.calls.map(([msg])=>msg.images?.length ?? 0)).toEqual([1,0,0]);
  });
  expect(web).toHaveBeenCalledTimes(1);
});

it("does not restore an expired image reference", async () => {
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  try {
    await receive([
      incoming([image({full_url:cdn+"?once"})],{message_id:"image-before-clock-change"}),
      incoming([quote({svr_id:"image-before-clock-change"})],{message_id:"quote-after-expiry"}),
    ],async(msg,signal)=>{
      if (msg.externalId === "image-before-clock-change") {
        web.mockResolvedValueOnce(pngResponse());
        await expect(msg.images![0].load(signal)).resolves.toEqual(png);
        clock.mockReturnValue(now+10*60_000+1);
      } else expect(msg.images).toBeUndefined();
    });
    expect(web).toHaveBeenCalledTimes(2);
  } finally { clock.mockRestore(); }
});
