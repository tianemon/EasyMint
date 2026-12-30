import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { miBoImageSettings } from "./mibo-image-settings";
import { miBoImageTools } from "./mibo-images";
import { Store } from "./store";
import { getNativeConfig } from "./native-config";
import { MiBoFileStore } from "./mibo-file-store";
import { MintBotInputs } from "./mintbot-inputs";
import { uploadedAttachment } from "./mintbot-attachments";
vi.mock("electron", () => ({ app: { isPackaged: false, getPath: () => tmpdir() } }));
const roots: string[] = [];
afterEach(() => {
  vi.unstubAllGlobals();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), "mibo-img-"));
  roots.push(root);
  const main = new Store(root);
  const host = new Store(root, path.join(root, "mintbot"));
  return { root, main, host };
}
const setup = (name: string) => {
  const endpoint = {
    id: "em-image-" + name,
    model: "gpt-image-2.6-flare",
    protocol: "openai" as const,
    name,
    apiKey: "key-" + name,
    baseUrl: "https://" + name + ".invalid/v1",
  };
  return {
    customImages: [endpoint],
    imageModel: { provider: endpoint.id, model: endpoint.model },
    imagePrompts: [{ id: "style", title: "风格", prompt: name, isDefault: true }],
  };
};
it("keeps MiBo independent and never activates a previous desktop binding", async () => {
  const { main, host } = fixture();
  await (await getNativeConfig(main)).setNativeAi({ ...setup("mint"), imageEnabled: true });
  const cfg = miBoImageSettings(host, true);
  const save = (input: unknown) => cfg.save(input, () => true);
  await expect(cfg.save({ source: "easymint", enabled: true }, () => false)).rejects.toThrow("管理权限");
  expect(cfg.current()).toBeUndefined();
  await expect(save({ source: "easymint", enabled: true })).rejects.toThrow();
  await save({ source: "own", enabled: true });
  expect(cfg.current()).toBeUndefined();
  const changes = setup("bot");
  await save({ base: (await cfg.read()).nativeAi, changes });
  const read = await cfg.read();
  expect(JSON.stringify(read)).not.toMatch(/key-(mint|bot)/);
  expect(read.nativeAi.customImages?.[0]).toMatchObject({apiKey:"",keyLength:"key-bot".length});
  expect(read.nativeAi.imageModel).toEqual(changes.imageModel);
  const alias={...changes.customImages[0]!,id:"em-image-alias",baseUrl:changes.customImages[0]!.baseUrl+"/"};
  await expect(save({base:read.nativeAi,importedId:alias.id,changes:{customImages:[...read.nativeAi.customImages!,alias]}})).rejects.toThrow("已存在");
  const duplicate={id:"style-copy",title:"duplicate",prompt:" bot "};
  await expect(save({base:read.nativeAi,importedId:duplicate.id,changes:{imagePrompts:[...read.nativeAi.imagePrompts!,duplicate]}})).rejects.toThrow("已存在");
  expect((await cfg.read()).nativeAi).toEqual(read.nativeAi);
  await save({
    base: read.nativeAi,
    changes: { customImages: read.nativeAi.customImages?.map((e) => ({ ...e, name: "new" })) },
  });
  expect(cfg.current()?.getSettings().nativeAi?.customImages?.[0]?.apiKey).toBe("key-bot");
  await expect(
    save({
      base: read.nativeAi,
      changes: { customImages: read.nativeAi.customImages?.map((e) => ({ ...e, baseUrl: "https://other.invalid" })) },
    }),
  ).rejects.toThrow("API Key");
  await save({ source: "own", enabled: false });
  expect(cfg.current()).toBeUndefined();
  await save({ source: "own", enabled: true });
  expect(miBoImageSettings(host, true).current()?.getSettings().nativeAi?.imagePrompts?.[0]?.prompt).toBe("bot");
  expect(main.getSettings().nativeAi?.imageModel).toEqual(setup("mint").imageModel);
  writeFileSync(path.join(main.getDataDir(), "mintbot", "image-source.json"), JSON.stringify({source:"easymint",enabled:true}));
  expect(miBoImageSettings(host,true).current()).toBeUndefined();
  expect(miBoImageSettings(main, false).current()).toBeUndefined();
  writeFileSync(path.join(main.getDataDir(), "mintbot", "image-source.json"), "{");
  expect(miBoImageSettings(host, true).current()).toBeUndefined();
});
it("uses the real provider adapter for private attachments and follow-up edits without accepting host paths", async () => {
  const { main, root } = fixture();
  const cfg = miBoImageSettings(main, false);
  const save = (input: unknown) => cfg.save(input, () => true);
  await expect(save({ enabled: true, source: "easymint" })).rejects.toThrow();
  await save({ source: "own", enabled: true });
  const changes = setup("bot");
  await save({ base: (await cfg.read()).nativeAi, changes });
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=";
  const image = uploadedAttachment({
    name: "example.png",
    type: "image/png",
    data: Uint8Array.from(Buffer.from(png, "base64")).buffer,
  });
  const inputs = new MintBotInputs(root, randomUUID()),
    archive = new MiBoFileStore(path.join(root, "delivered-files"));
  const owner = randomUUID();
  inputs.accept({ id: owner, files: [image], text: "改成夜景", clientId: randomUUID() });
  const claimed = inputs.claimNext()!;
  const activity = vi.fn();
  const tool = miBoImageTools({
    owner,
    archive,
    inputs,
    store: cfg.current()!,
    signal: new AbortController().signal,
    guard: () => {
      if (!cfg.current()) throw Error("disabled");
    },
    activity,
    attachments: () => claimed.files,
  })[1]!;
  const run = (args: object) => tool.execute(randomUUID(), args, undefined, undefined, {} as never);
  const send = vi.fn(
    async (_url: unknown, _opts: RequestInit) => new Response(JSON.stringify({ data: [{ b64_json: png }] })),
  );
  vi.stubGlobal("fetch", send);
  await expect(run({ prompt: "edit", reference_paths: ["/tmp/private"] })).rejects.toThrow();
  await expect(run({ prompt: "edit", reference_ids: [randomUUID()] })).rejects.toThrow();
  expect(send).not.toHaveBeenCalled();
  const result = await run({ prompt: "改成夜景", reference_ids: [image.id] });
  expect(result.isError).not.toBe(true);
  const file = inputs.deliveredFiles(owner, 1)[0]!;
  expect(JSON.stringify(result.content)).toContain(file.id);
  expect(inputs.privateChatDigest(file.id)).toBe(archive.get(file.id)?.sha256);
  expect(String(send.mock.calls[0]?.[0])).toBe("https://bot.invalid/v1/images/edits");
  expect(JSON.parse(String(send.mock.calls[0]?.[1].body)).images[0].image_url).toContain(png);
  await run({ prompt: "换一个背景", reference_ids: [file.id] });
  expect(inputs.deliveredFiles(owner, 1)).toHaveLength(2);
  writeFileSync(archive.get(file.id)!.path, Buffer.alloc(Buffer.from(png, "base64").length));
  await expect(run({ prompt: "change", reference_ids: [file.id] })).rejects.toThrow();
  expect(send).toHaveBeenCalledTimes(2);
  expect(activity.mock.calls.at(-1)?.[1]).toBe(false);
  await save({ source: "own", enabled: false });
  await expect(run({ prompt: "disabled" })).rejects.toThrow("disabled");
});

it("accepts a simultaneous import only once and preserves separate accounts on one route", async () => {
  const { host } = fixture();
  const cfg = miBoImageSettings(host, true);
  const base = (await cfg.read()).nativeAi;
  const item = setup("one").customImages[0]!;
  const submit = () => cfg.save({base, importedId:item.id, changes:{customImages:[item]}},()=>true);
  const results = await Promise.allSettled([submit(), submit()]);
  expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
  const current = (await cfg.read()).nativeAi;
  expect(current.customImages).toHaveLength(1);
  const second = {...item, id:"em-image-two", apiKey:"second-account"};
  await cfg.save({base:current, importedId:second.id, changes:{customImages:[...current.customImages!,second]}},()=>true);
  expect((await cfg.read()).nativeAi.customImages).toHaveLength(2);
  expect(cfg.current()).toBeUndefined();
});
