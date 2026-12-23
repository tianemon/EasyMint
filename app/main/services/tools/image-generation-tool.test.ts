import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Store } from "../store";
import { createImageGenerationTool } from "./image-generation-tool";
import type { AgentPermissionService } from "../permission/agent-permission-service";

const runtime = vi.hoisted(() => ({ getModelOfType: vi.fn(() => ({ provider: "fixture", id: "image", input: ["text", "image"] })), generateImages: vi.fn() }));
vi.mock("../pi-init", () => ({ getModelRuntime: async () => runtime }));
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); vi.clearAllMocks(); });
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64");
function setup(onSaved?: Parameters<typeof createImageGenerationTool>[3]) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "em-image-")); roots.push(root);
  const store = new Store(path.join(root, "settings"));
  store.saveSettings({ ...store.getSettings(), nativeAi: { imageModel: { provider: "fixture", model: "image" } } });
  const permission = vi.fn<ReturnType<AgentPermissionService["createCanUseTool"]>>(async () => ({ behavior: "allow" }));
  const tool = createImageGenerationTool(root, store, permission, onSaved);
  return { root, tool, permission, store };
}
const response = () => ({ provider: "fixture", model: "image", stopReason: "stop", output: [{ type: "image", data: png.toString("base64"), mimeType: "image/png" }], usage: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 3, cost: { input: 0, output: 0.04, cacheRead: 0, cacheWrite: 0, total: 0.04 } } });

describe("image generation assets", () => {
  it("registers a saved image once and keeps the original result if the asset index is unavailable", async () => {
    const saved = vi.fn(async (file: string) => {
      expect(fs.readFileSync(file)).toEqual(png);
      throw new Error("test delivery unavailable");
    });
    const { tool } = setup(saved);
    runtime.generateImages.mockResolvedValueOnce(response());
    const result = await tool.execute("create-once", { prompt: "fixture", output_path: "generated" }, undefined, undefined, {} as never);
    expect(saved).toHaveBeenCalledTimes(1);
    expect(runtime.generateImages).toHaveBeenCalledTimes(1);
    expect(result.details).toMatchObject({generatedImagePath: expect.stringMatching(/generated\.png$/)});
    expect(result.usage).toEqual(response().usage);
  });

  it("uses native credentials API, passes references and cancellation, and returns metered output", async () => {
    const { root, tool } = setup();
    fs.writeFileSync(path.join(root, "reference.png"), png);
    runtime.generateImages.mockResolvedValue(response());
    const signal = new AbortController().signal;
    const result = await tool.execute("call", { prompt: "edit", output_path: "asset", reference_paths: ["reference.png"] }, signal, undefined, {} as never);
    expect(fs.readFileSync(path.join(root, "asset.png"))).toEqual(png);
    expect(result.usage?.cost.total).toBe(0.04);
    expect(result.details).toEqual({ generatedImagePath: path.join(fs.realpathSync(root), "asset.png"), usageProvider: "fixture", usageModel: "image" });
    expect(runtime.generateImages).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ input: [expect.objectContaining({ text: "edit" }), expect.objectContaining({ type: "image" })] }), { signal });
  });
  it("rejects existing assets before charging the provider", async () => {
    const { root, tool } = setup(); fs.writeFileSync(path.join(root, "asset.png"), "original");
    await expect(tool.execute("call", { prompt: "draw", output_path: "asset" }, undefined, undefined, {} as never)).rejects.toThrow("already exists");
    expect(runtime.generateImages).not.toHaveBeenCalled();
    expect(fs.readFileSync(path.join(root, "asset.png"), "utf8")).toBe("original");
  });
  it("rejects an output directory symlink escaping the project before charging", async () => {
    const { root, tool } = setup();
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "em-image-outside-")); roots.push(outside);
    fs.symlinkSync(outside, path.join(root, "linked"), process.platform === "win32" ? "junction" : "dir");
    await expect(tool.execute("call", { prompt: "draw", output_path: "linked/asset" }, undefined, undefined, {} as never)).rejects.toThrow("inside the project");
    expect(runtime.generateImages).not.toHaveBeenCalled();
  });
  it("rejects oversized reference files before reading or charging", async () => {
    const { root, tool } = setup();
    const file = path.join(root, "large.png");
    fs.writeFileSync(file, png); fs.truncateSync(file, 10 * 1024 * 1024 + 1);
    await expect(tool.execute("call", { prompt: "edit", output_path: "asset", reference_paths: [file] }, undefined, undefined, {} as never)).rejects.toThrow("10 MiB");
    expect(runtime.generateImages).not.toHaveBeenCalled();
  });
  it("rejects oversized returned base64 before allocating a decoded image", async () => {
    const { root, tool } = setup();
    const encoded = "A".repeat(41 * 1024 * 1024);
    runtime.generateImages.mockResolvedValueOnce({ ...response(), output: [{ type: "image", data: encoded, mimeType: "image/png" }] });
    const decode = vi.spyOn(Buffer, "from");
    try {
      const result = await tool.execute("call", { prompt: "draw", output_path: "asset" }, undefined, undefined, {} as never);
      expect(result.isError).toBe(true);
      expect(decode.mock.calls.some(call => call[0] === encoded)).toBe(false);
      expect(fs.existsSync(path.join(root, "asset.png"))).toBe(false);
    } finally { decode.mockRestore(); }
  });
  it("does not save a late cancelled result and retains charged usage", async () => {
    const { root, tool } = setup(); const controller = new AbortController();
    runtime.generateImages.mockImplementationOnce(async () => { controller.abort(); return response(); });
    const result = await tool.execute("call", { prompt: "draw", output_path: "asset" }, controller.signal, undefined, {} as never);
    expect(result.isError).toBe(true); expect(result.usage?.cost.total).toBe(0.04);
    expect(fs.existsSync(path.join(root, "asset.png"))).toBe(false);
  });
  it("rechecks permissions after reading references and before a charged request", async () => {
    const { root, tool, permission } = setup();
    fs.writeFileSync(path.join(root, "reference.png"), png);
    let allowed = true;
    permission.mockImplementation(async name => {
      if (name === "read") { allowed = false; return { behavior: "allow" }; }
      return allowed ? { behavior: "allow" } : { behavior: "deny", message: "revoked before generation" };
    });
    await expect(tool.execute("call", { prompt: "edit", output_path: "asset", reference_paths: ["reference.png"] }, undefined, undefined, {} as never)).rejects.toThrow("revoked before generation");
    expect(runtime.generateImages).not.toHaveBeenCalled();
  });
  it("rechecks live write permission after the paid request", async () => {
    const { root, tool, permission } = setup();
    runtime.generateImages.mockImplementationOnce(async () => { permission.mockResolvedValue({ behavior: "deny", message: "revoked" } as never); return response(); });
    const result = await tool.execute("call", { prompt: "draw", output_path: "asset" }, undefined, undefined, {} as never);
    expect(result.isError).toBe(true); expect(fs.existsSync(path.join(root, "asset.png"))).toBe(false);
  });
});

it("uses only a selected manual preset, allows one-shot overrides and ignores legacy note keys",async()=>{
  const {store,tool}=setup();
  const items=Array.from({length:25},(_,i)=>({id:String(i),title:"风格"+i,prompt:"手绘要求"+i+"。"}));
  const configure=(imagePrompts:typeof items)=>{
    const nativeAi={imageModel:{provider:"fixture",model:"image"},imagePrompts,imageMemoryKeys:["a".repeat(64)]};
    store.saveSettings({...store.getSettings(),nativeAi});
  };
  const run=async(preset?:string)=>{
    runtime.generateImages.mockResolvedValueOnce(response());
    await tool.execute("call",{prompt:"画一间书店",preset},undefined,undefined,{} as never);
    return runtime.generateImages.mock.calls.at(-1)?.[1].input[0].text;
  };
  configure(items);
  expect(await run()).toBe("画一间书店");
  expect(store.getSettings().nativeAi).not.toHaveProperty("imageMemoryKeys");
  configure(items.map((p,i)=>({...p,isDefault:i===20})));
  expect(await run()).toMatch(/^手绘要求20。.*画一间书店$/s);
  expect(await run("24")).toMatch(/^手绘要求24。.*画一间书店$/s);
  expect(await run("")).toBe("画一间书店");
  expect(await run()).toContain("手绘要求20。");
  await expect(tool.execute("missing",{prompt:"test",preset:"removed"},undefined,undefined,{} as never)).rejects.toThrow("Unknown image prompt");
  expect(runtime.generateImages).toHaveBeenCalledTimes(5);
});

describe("configured image routes",()=>{
 const openai={id:"em-image-direct",name:"OpenAI",model:"gpt-image-2.6-flare",protocol:"openai" as const,baseUrl:"https://api.openai.com/v1",apiKey:"fixture-only"};
 const active={imageEnabled:true,imageModel:{provider:openai.id,model:openai.model},customImages:[openai]};
 const run=(tool:ReturnType<typeof createImageGenerationTool>,options:Record<string,unknown>)=>tool.execute("call",{prompt:"draw",...options},undefined,undefined,{} as never);
 it.each(["帮我生成一张海边日落的壁纸","画一张黄昏的海边"])("uses the configured default directly for %s", async prompt=>{
   const {store,tool}=setup();
   store.saveSettings({...store.getSettings(),nativeAi:active});
   runtime.generateImages.mockResolvedValueOnce(response());
   const update=vi.fn();
   const result=await tool.execute("draw",{prompt,size:"1920×1080"},undefined,update,{} as never);
   expect(runtime.getModelOfType).toHaveBeenCalledWith("image",openai.id,openai.model);
   expect(runtime.generateImages).toHaveBeenCalledOnce();
   expect(runtime.generateImages.mock.calls[0]?.[2].metadata.openaiImages.size).toBe("1920x1088");
   expect(JSON.stringify(result.content)).toContain("1920x1088");
   expect(update).not.toHaveBeenCalled();
 });
 it("supports asking for a batch then referring to the second output",async()=>{
   const publish=vi.fn(async()=>{});
   const {tool,store,root}=setup(publish);
   store.saveSettings({...store.getSettings(),nativeAi:active});
   runtime.generateImages.mockResolvedValueOnce({...response(),output:[...response().output,...response().output]}).mockResolvedValueOnce(response());
   const result=await run(tool,{aspect_ratio:"16:9",count:2,output_path:"seaside"});
   expect(publish.mock.calls).toMatchObject([[expect.any(String),"call",expect.anything(),expect.anything(),0],[expect.any(String),"call",expect.anything(),expect.anything(),1]]);
   expect(result.details).toMatchObject({generatedImagePaths:["seaside.png","seaside-2.png"].map(f=>path.join(fs.realpathSync(root),f))});
   expect(runtime.generateImages.mock.calls[0]?.[2].metadata.openaiImages).toMatchObject({size:"1536x864",n:2});
   await run(tool,{prompt:"change the second to sunset",reference_paths:["seaside-2.png"],model:"gpt-image-2.6-sunburst"});
   expect(runtime.getModelOfType).toHaveBeenLastCalledWith("image",openai.id,"gpt-image-2.6-sunburst");
   expect(runtime.generateImages.mock.calls[1]?.[1].input[1].data).toBe(png.toString("base64"));
 });
 it("keeps partial results visible and identifies exactly how many files were saved",async()=>{
   const {tool,store,root}=setup();
   store.saveSettings({...store.getSettings(),nativeAi:active});
   runtime.generateImages.mockResolvedValueOnce(response());
   const result=await run(tool,{count:2,output_path:"pair"});
   expect(result.isError).toBe(true);
   expect(result.details).toMatchObject({generatedImagePaths:[path.join(fs.realpathSync(root),"pair.png")]});
   expect(result.content[0]).toMatchObject({text:expect.stringContaining("Saved 1 of 2")});
   expect(runtime.generateImages).toHaveBeenCalledOnce();
   expect(result.usage).toEqual(response().usage);
 });
 it("blocks disabled stale tools and unsupported combinations before a charge",async()=>{
   const {tool,store}=setup();
   store.saveSettings({...store.getSettings(),nativeAi:active});
   for(const opts of [{size:"1920x1080",aspect_ratio:"9:16"},{aspect_ratio:"0:1"},{format:"jpeg",background:"transparent"},{compression:80},{size:"100x200"},{mask_path:"no-file"},{format:"svg"},{provider:"missing"},{count:11},{frame_count:2},{mask_path:"a",markup_path:"b",reference_paths:["c"]}]){
     await expect(run(tool,opts)).rejects.toThrow();
   }
   store.saveSettings({...store.getSettings(),nativeAi:{...active,imageEnabled:false}});
   await expect(run(tool,{})).rejects.toThrow("disabled");
   expect(runtime.generateImages).not.toHaveBeenCalled();
 });
 it("validates a transparent overlay and keeps it separate from the reference array",async()=>{
   const {tool,store,root}=setup();
   store.saveSettings({...store.getSettings(),nativeAi:active});
   const {createCanvas}=await import("@napi-rs/canvas");
   const canvas=createCanvas(8,8);
   fs.writeFileSync(path.join(root,"overlay.png"),canvas.toBuffer("image/png"));
   runtime.generateImages.mockResolvedValueOnce(response());
   await run(tool,{reference_paths:["overlay.png"],markup_path:"overlay.png"});
   const [,context,options]=runtime.generateImages.mock.calls[0]!;
   expect(context.input).toHaveLength(2);
   expect(options.metadata.openaiImages.markup.image_url).toMatch(/^data:image\/png/);
 });
});

it("lists the default and alternate routes and looks up manual presets without exposing credentials",async()=>{
 const {createImageCatalogTool}=await import("./image-generation-tool");
 const {store,permission,root}=setup();
 const custom={id:"em-image-example",name:"OpenAI",protocol:"openai" as const,model:"gpt-image-2.6-flare",baseUrl:"https://example.invalid",apiKey:"fixture-private-key"};
 const settings={imageModel:{provider:"fixture",model:"image"},customImages:[custom],imagePrompts:[{id:"art",title:"水彩",prompt:"淡彩纸纹",isDefault:true}]};
 store.saveSettings({...store.getSettings(),nativeAi:settings});

 const tool=createImageGenerationTool(root,store,permission);
 const api=Object.assign(runtime,{getAvailableOfType:vi.fn(async(_type:string,provider:string)=>[{id:provider==="fixture"?"image":custom.model,input:["text","image"]}])});
 const result=await createImageCatalogTool(store).execute("list",{},undefined,undefined,{} as never);
 expect(JSON.stringify(result.content)).toContain(custom.model);
 expect(JSON.stringify(result.content)).not.toContain(custom.apiKey);
 expect(api.getAvailableOfType).toHaveBeenCalledTimes(2);
 runtime.generateImages.mockResolvedValueOnce(response());
 await tool.execute("render",{provider:"openai",prompt:"draw"},undefined,undefined,{} as never);
 expect(runtime.getModelOfType).toHaveBeenCalledWith("image",custom.id,custom.model);
 expect(JSON.stringify(result.content)).toContain("水彩");
 expect(JSON.stringify(result.content)).not.toContain("淡彩纸纹");
 const detail=await createImageCatalogTool(store).execute("detail",{preset:"art"},undefined,undefined,{} as never);
 expect(JSON.stringify(detail.content)).toContain("淡彩纸纹");
 expect(runtime.generateImages.mock.calls[0]?.[1].input[0].text).toContain("淡彩纸纹");
});
