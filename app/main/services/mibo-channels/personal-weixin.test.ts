import { createCipheriv, createDecipheriv, createHash } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { weixin } from "./personal-weixin";
import { channelImageLimit, channelImageMaxBytes, type ChannelMessage, type ChannelOptions } from "./types";

type Planned=import("./formula-reply").ChannelFormulaReply;
const plan=vi.hoisted(()=>vi.fn<typeof import("./formula-reply").planChannelFormulaReply>(async function*(text){yield {type:"text",text};}));
function mockPlan(parts:Planned[]){
  plan.mockImplementationOnce(async function*(){yield* parts;});
}
vi.mock("./formula-reply", () => ({ planChannelFormulaReply: plan }));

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
async function receive(updates: unknown[], onMessage: (msg: ChannelMessage, active: AbortSignal) => Promise<void>, raw = false, restoreReply?: ChannelOptions["restoreReply"],registerOwnerSend?:ChannelOptions["registerOwnerSend"]) {
  const ctrl = new AbortController();
  const received = vi.fn(async (msg: ChannelMessage) => onMessage(msg, ctrl.signal));
  const cursor = vi.fn(() => ctrl.abort());
  const payload = JSON.stringify({ ret: 0, msgs: updates, get_updates_buf: "after" });
  web.mockResolvedValueOnce(new Response(raw ? payload.replace(/"UINT64_(\d+)"/gu,"$1") : payload));
  await weixin.start({ credentials: { botToken: "private-bot-token" }, signal: ctrl.signal, receive: received,
    saveCursor: cursor, restoreReply,registerOwnerSend, status: () => {} });
  expect(cursor).toHaveBeenCalledExactlyOnceWith("after");
  return received;
}
beforeEach(() => { web.mockReset(); plan.mockReset(); vi.stubGlobal("fetch", web); });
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

it("sends one default TEXT item for Markdown, keeping copyable TeX and the verified original route",async()=>{
  await receive([incoming([text("请解释公式")])],async msg=>{
    web.mockResolvedValueOnce(new Response('{"ret":0}'));
    await msg.reply("# 小结\n\n**结果：** $E=mc^2$\n\n- 有用\n- 可复制");
  });
  expect(web).toHaveBeenCalledTimes(2);
  expect(JSON.parse(String(web.mock.calls[1][1]?.body)).msg).toMatchObject({
    to_user_id:"paired-sender@im.wechat",context_token:"private-route",
    item_list:[{type:1,text_item:{text:"小结\n\n结果： $E=mc^2$\n\n- 有用\n- 可复制"}}],
  });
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

const api = "https://ilinkai.weixin.qq.com/ilink/bot/";
const uploadUrl = "https://novac2c.cdn.weixin.qq.com/c2c/upload";
const jsonResponse = (data: object) => Response.json(data);
const sent = () => web.mock.calls.filter(([url]) => url === api + "sendmessage")
  .map(([,init]) => JSON.parse(String(init?.body)).msg);
const typeOf = (msg: ReturnType<typeof sent>[number]) => msg.item_list[0].type;
function uploadReady(download: string, full?: string) {
  web.mockResolvedValueOnce(jsonResponse({ ret: 0, upload_param: "test-upload+/=", ...(full ? {upload_full_url: full} : {}) }))
    .mockResolvedValueOnce(new Response(null, {headers: {"x-encrypted-param": download}}));
}
const formula = (raw: string) => ({ type: "formula" as const, raw, png });
const prose = (text: string) => ({ type: "text" as const, text });
const ack = () => web.mockResolvedValueOnce(jsonResponse({ret: 0}));

it("sends text, each PNG display formula and following text in separate bubbles on the exact original direct route", async () => {
  const content = "说明\n\n$$x^2$$\n\n中间\n\n$$y^2$$\n\n总结";
  mockPlan([prose("**说明**"), formula("$$x^2$$"), prose("中间"), formula("$$y^2$$"), prose("总结")]);
  await receive([incoming([text("请说明")])], async (message, signal) => {
    ack();uploadReady("first+/=", uploadUrl + "?signature=fixture");ack();ack();uploadReady("second");ack();ack();
    await message.reply(content, signal);
  });
  expect(plan).toHaveBeenCalledExactlyOnceWith(content,{shouldContinue:expect.any(Function)});
  expect(sent().map(typeOf)).toEqual([1,2,1,2,1]);
  expect(sent().filter(msg => typeOf(msg) === 1).map(msg => msg.item_list[0].text_item.text)).toEqual(["说明\n\n$$x^2$$", "中间\n\n$$y^2$$", "总结"]);
  expect(sent().map(msg => [msg.to_user_id, msg.context_token])).toEqual(Array(5).fill(["paired-sender@im.wechat","private-route"]));
  expect(sent().every(msg => msg.item_list.length === 1)).toBe(true);
  expect(new Set(sent().map(msg => msg.client_id)).size).toBe(5);
  const metadata = web.mock.calls.filter(([url]) => url === api + "getuploadurl");
  const uploaded = web.mock.calls.filter(([url]) => typeof url === "string" && url.startsWith(uploadUrl));
  expect(uploaded).toHaveLength(2);
  const leases = metadata.map(([,init]) => JSON.parse(String(init?.body)));
  expect(leases[0].aeskey).not.toBe(leases[1].aeskey);
  expect(leases[0].filekey).not.toBe(leases[1].filekey);
  const pngs = sent().filter(msg => typeOf(msg) === 2).map(msg => msg.item_list[0].image_item);
  for (const [i, [url, init]] of uploaded.entries()) {
    const lease = leases[i];
    const ciphertext = init!.body as Buffer;
    expect(init).toMatchObject({ method: "POST", credentials: "omit", redirect: "error" });
    expect(init!.headers).toEqual({"Content-Type":"application/octet-stream"});
    expect(lease).toMatchObject({ media_type: 1, to_user_id: "paired-sender@im.wechat", rawsize: png.length, no_need_thumb: true,
      rawfilemd5: createHash("md5").update(png).digest("hex"), filesize: ciphertext.length });
    expect(JSON.stringify(lease)).not.toContain("private-route");
    const key = Buffer.from(lease.aeskey, "hex");
    const decipher = createDecipheriv("aes-128-ecb", key, null);
    expect(Buffer.concat([decipher.update(ciphertext), decipher.final()])).toEqual(png);
    expect(pngs[i]).toEqual({mid_size:ciphertext.length,media:{encrypt_query_param:i === 0 ? "first+/=" : "second",
      aes_key: Buffer.from(lease.aeskey, "ascii").toString("base64"), encrypt_type: 1}});
    expect(url).toBe(i === 0 ? uploadUrl + "?signature=fixture" :
      uploadUrl + "?" + new URLSearchParams({encrypted_query_param:"test-upload+/=",filekey:lease.filekey}));
  }
});

it("sends five standalone formulas as five ordered images without an app formula cap",async()=>{
  const actual=await vi.importActual<typeof import("./formula-reply")>("./formula-reply");
  const blocks=Array.from({length:5},(_,n)=>"第"+(n+1)+"项\n\n$$x="+(n+1)+"$$\n");
  const content=blocks.join("\n")+"总结";
  plan.mockImplementationOnce(actual.planChannelFormulaReply);
  await receive([incoming([text("请举五例")])],async message=>{
    for(let n=0;n<5;n++){ack();uploadReady("formula-"+n);ack();}
    ack();
    await message.reply(content);
  });
  expect(sent().map(typeOf)).toEqual([1,2,1,2,1,2,1,2,1,2,1]);
  expect(sent().filter(msg=>typeOf(msg)===1).map(msg=>msg.item_list[0].text_item.text)).toEqual([
    ...blocks.map((block,index)=>index<blocks.length-1?block+"\n":block),"总结",
  ]);
});

it("uses remaining reply time for exact unsent text when optional media has run out of time",async()=>{
  const intro="说明\n\n",raw="$$x=1$$\n",suffix="后续\n\n$$y=2$$\n\n总结";
  const content=intro+raw+suffix;
  mockPlan([prose(intro),formula(raw),prose("后续\n\n"),formula("$$y=2$$\n"),prose("\n总结")]);
  let jump=0;
  const original=performance.now.bind(performance);
  const clock=vi.spyOn(performance,"now").mockImplementation(()=>original()+jump);
  try{
    await receive([incoming([text("time budget")])],async message=>{
      ack();uploadReady("first");
      web.mockImplementationOnce(async()=>{jump=19_000;return jsonResponse({ret:0});});
      ack();
      await message.reply(content);
    });
    expect(sent().map(typeOf)).toEqual([1,2,1]);
    expect(sent().filter(msg=>typeOf(msg)===1).map(msg=>msg.item_list[0].text_item.text)).toEqual([intro+raw,suffix]);
  }finally{clock.mockRestore();}
});

it.each([
  ["before-upload", "explicit refusal", false],
  ["bad-domain", "malicious signed URL", false],
  ["missing-receipt", "CDN returned no download receipt", false],
  ["after-upload", "image message refused", false],
  ["after-send", "ambiguous final receipt", true],
] as const)("preserves the suffix and never retries an uncertain image (%s: %s)", async (phase,_label, _uncertain) => {
  const raw = "$$\\frac{a}{b}$$";
  mockPlan([prose("开头"),formula(raw),prose("末尾")]);
  await receive([incoming([text("test")])], async message => {
    ack();
    if (phase === "before-upload") {
      web.mockResolvedValueOnce(jsonResponse({ret:403,errmsg:"private error"}));
    } else if (phase === "bad-domain") {
      web.mockResolvedValueOnce(jsonResponse({upload_full_url:"https://novac2c.cdn.weixin.qq.com.evil.invalid/c2c/upload",upload_param:"do-not-fallback"}));
    } else if (phase === "missing-receipt") {
      web.mockResolvedValueOnce(jsonResponse({upload_param:"fixture-signed"})).mockResolvedValueOnce(new Response(null));
    } else {
      uploadReady("fixture-download");
      if (phase === "after-upload") web.mockResolvedValueOnce(jsonResponse({ret:403,errmsg:"private error"}));
      else web.mockRejectedValueOnce(new Error("socket disappeared after enqueue"));
    }
    ack();
    await expect(message.reply(raw)).resolves.toBeUndefined();
  });
  const values = sent().filter(msg => typeOf(msg)===1).map(msg => msg.item_list[0].text_item.text);
  expect(values).toEqual(["开头\n\n" + raw,"末尾"]);
  expect(sent().filter(msg => typeOf(msg)===2)).toHaveLength(phase === "after-upload" || phase === "after-send" ? 1 : 0);
  expect(web.mock.calls.some(([url]) => typeof url==="string" && url.includes(".evil.invalid"))).toBe(false);
});

it("does not plan inline-only messages or missing-context messages, and skips empty bubbles", async () => {
  await receive([incoming([text("normal")]),incoming([text("no context")], {context_token:"",message_id:"ctx-less"})], async message => {
    ack();
    await message.reply(message.externalId === "ctx-less" ? "$$x$$" : "只说 $x$");
  });
  expect(plan).not.toHaveBeenCalled();
  expect(sent().map(msg => msg.item_list[0].text_item.text)).toEqual(["只说 $x$", "$$x$$"]);
});

it("skips empty text around formulas and restores queued replies to the original sender and context", async () => {
  let restore: Parameters<NonNullable<ChannelOptions["restoreReply"]>>[0];
  await receive([incoming([text("恢复队列")])], async message => {
    const raw = "$$x^2$$";
    mockPlan([prose(" "), formula(raw), prose("\n\n")]);
    ack();uploadReady("offline-restored");ack();
    await restore!(message.route!,raw);
    await expect(restore!("bad JSON",raw)).rejects.toThrow(/^WEIXIN_REPLY_ROUTE_INVALID$/u);
  }, false, sender => { restore = sender; });
  expect(sent()).toHaveLength(2);
  expect(sent()[0]).toMatchObject({to_user_id:"paired-sender@im.wechat",context_token:"private-route",item_list:[{type:1,text_item:{text:"$$x^2$$"}}]});
  expect(sent()[1]).toMatchObject({to_user_id:"paired-sender@im.wechat",context_token:"private-route",item_list:[{type:2}]});
});

it("aborts in-progress image upload and a queued send without leaking later bubbles when a turn is canceled", async () => {
  const cancel = new AbortController();
  mockPlan([prose("开头"),formula("$$x$$"),prose("不该发送")]);
  await receive([incoming([text("cancel")])], async message => {
    ack();
    web.mockResolvedValueOnce(jsonResponse({upload_param:"fixture"})).mockImplementationOnce(async (_url, init) => {
      cancel.abort();
      expect(init?.signal?.aborted).toBe(true);
      return new Response(null, {headers:{"x-encrypted-param":"already-aborted"}});
    });
    const live = message.reply("$$x$$", cancel.signal);
    const queued = message.reply("队列不该发送", cancel.signal);
    await Promise.all([expect(live).rejects.toBeDefined(),expect(queued).rejects.toBeDefined()]);
  });
  expect(sent().map(msg => msg.item_list[0].text_item.text)).toEqual(["开头\n\n$$x$$"]);
});

it("reports uncertainty only for essential text, skips that image, and still attempts the suffix in order", async () => {
  const raw = "$$x$$";
  mockPlan([prose("先写"),formula(raw),prose("最后一句")]);
  await receive([incoming([text("text receipt")])], async message => {
    web.mockRejectedValueOnce(new Error("primary text ACK missing"));
    ack();
    await expect(message.reply(raw)).rejects.toThrow(/^WEIXIN_REPLY_UNCONFIRMED$/u);
  });
  expect(web.mock.calls.some(([url]) => url===api+"getuploadurl")).toBe(false);
  expect(sent().map(msg=>msg.item_list[0].text_item.text)).toEqual(["先写\n\n$$x$$","最后一句"]);
});

it("serializes concurrent live replies without mixing content or credentials between paired users", async () => {
  let prior: ChannelMessage;
  const raw = "$$a$$";
  mockPlan([prose("甲"),formula(raw),prose("甲结尾")]);
  await receive([incoming([text("first")]),incoming([text("second")], {
    from_user_id:"other@im.wechat",context_token:"other-route",message_id:"different-user",
  })], async message => {
    if (message.externalId !== "different-user") { prior = message; return; }
    ack();uploadReady("sequence-order");ack();ack();ack();
    await Promise.all([prior!.reply(raw),message.reply("乙")]);
  });
  expect(sent().map(msg=>[msg.to_user_id,msg.context_token,typeOf(msg)])).toEqual([
    ["paired-sender@im.wechat","private-route",1],
    ["paired-sender@im.wechat","private-route",2],
    ["paired-sender@im.wechat","private-route",1],
    ["other@im.wechat","other-route",1],
  ]);
});

it("receives a file-only iLink message lazily and sends the exact bytes on its original route",async()=>{
  const bytes=Buffer.from("<svg>旅行</svg>"),name="旅行.svg";
  const file={type:4,file_item:{file_name:name,len:String(bytes.length),media:{full_url:cdn+"?sig=hidden",aes_key:Buffer.from(key.toString("hex")).toString("base64")}}};
  let received:Uint8Array|undefined;
  await receive([incoming([file])],async(msg,signal)=>{
    expect(JSON.stringify(msg.files)).not.toContain("hidden");
    expect(web).toHaveBeenCalledTimes(1);
    web.mockResolvedValueOnce(encrypted(bytes));
    received=await msg.files![0].load(signal);
    uploadReady("receipt-key");ack();
    await msg.reply("",signal,{name,bytes:received});
  });
  expect(Buffer.from(received!)).toEqual(bytes);
  const lease=JSON.parse(String(web.mock.calls.find(([url])=>url===api+"getuploadurl")![1]!.body));
  expect(lease.media_type).toBe(3);
  const payload=web.mock.calls.find(([url])=>String(url).startsWith(uploadUrl))![1]!.body as Buffer;
  const dec=createDecipheriv("aes-128-ecb",Buffer.from(lease.aeskey,"hex"),null);
  expect(Buffer.concat([dec.update(payload),dec.final()])).toEqual(bytes);
  expect(sent()).toMatchObject([{context_token:"private-route",to_user_id:"paired-sender@im.wechat",
    item_list:[{type:4,file_item:{file_name:name,len:String(bytes.length),media:{encrypt_query_param:"receipt-key"}}}]}]);
});

it("retains copyable math, a real rendered PNG and the suffix on a file-bearing iLink request",async()=>{
  const {planChannelFormulaReply}=await vi.importActual<typeof import("./formula-reply")>("./formula-reply");
  plan.mockImplementationOnce(source=>planChannelFormulaReply(source));
  const raw="$$\\frac{a}{b}=c$$";
  const document={type:4,file_item:{file_name:"题目.md",media:{full_url:cdn+"?request"}}};
  await receive([incoming([document,text("解释一下")])],async(msg,signal)=>{
    ack();uploadReady("formula-attachment");ack();ack();
    await msg.reply("解题\n\n"+raw+"\n\n结论",signal);
  });
  expect(sent().map(typeOf)).toEqual([1,2,1]);
  expect(sent()[0].item_list[0].text_item.text).toContain(raw);
  expect(sent()[2].item_list[0].text_item.text).toBe("结论");
  const meta=JSON.parse(String(web.mock.calls.find(([url])=>url===api+"getuploadurl")![1]?.body));
  expect(meta.media_type).toBe(1);
  const encoded=web.mock.calls.find(([url])=>String(url).startsWith(uploadUrl))![1]!.body as Buffer;
  const dec=createDecipheriv("aes-128-ecb",Buffer.from(meta.aeskey,"hex"),null);
  const rendered=Buffer.concat([dec.update(encoded),dec.final()]);
  expect(rendered.subarray(0,8).toString("hex")).toBe("89504e470d0a1a0a");
  expect(rendered.readUInt32BE(16)).toBeGreaterThan(1);
  expect(web.mock.calls.some(([url])=>String(url).includes("?request"))).toBe(false);
});

it("sends a standalone owner message without reusing a passive reply token",async()=>{
  let send!:Parameters<NonNullable<ChannelOptions["registerOwnerSend"]>>[0];
  await receive([incoming([text("earlier")])],async(_msg,signal)=>{
    ack();
    await send("paired-sender@im.wechat","本月汇总",signal);
  },false,undefined,fn=>{send=fn});
  expect(sent()).toHaveLength(1);
  expect(sent()[0]).toMatchObject({to_user_id:"paired-sender@im.wechat",item_list:[{type:1,text_item:{text:"本月汇总"}}]});
  expect(sent()[0]).not.toHaveProperty("context_token");
});

it("uploads a standalone PDF to the bound iLink owner, without a prior context token",async()=>{
  let send!:Parameters<NonNullable<ChannelOptions["registerOwnerSend"]>>[0];
  const name="本月汇总.pdf",bytes=Buffer.from("%PDF-1.4\nfixture");
  await receive([incoming([text("昨天的消息")])],async(_msg,signal)=>{
    uploadReady("report-key");ack();
    await send("paired-sender@im.wechat","",signal,{name,bytes});
  },false,undefined,fn=>{send=fn});
  expect(sent()).toMatchObject([{to_user_id:"paired-sender@im.wechat",item_list:[{type:4,file_item:{file_name:name,len:String(bytes.length)}}]}]);
  expect(sent()[0]).not.toHaveProperty("context_token");
});
