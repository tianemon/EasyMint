import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { syncCustomImageProviders } from "./custom-image-provider";
import { imageModelIds, type CustomImageEndpoint } from "../../shared/native-ai";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
  vi.unstubAllGlobals();
});

async function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "em-img-")); roots.push(root);
  fs.writeFileSync(path.join(root, "models.json"), JSON.stringify({ providers: {} }));
  fs.writeFileSync(path.join(root, "auth.json"), "{}");
  return ModelRuntime.create({ modelsPath: path.join(root, "models.json"), authPath: path.join(root, "auth.json"), allowModelNetwork: false });
}

const openai: CustomImageEndpoint = {
  id: "em-image-a1", name: "GPT Image", protocol: "openai",
  baseUrl: "https://api.example.com/v1", model: "gpt-image-2", apiKey: "sk-test",
};
const template: CustomImageEndpoint = {
  id: "em-image-b2", name: "Custom", protocol: "template",
  baseUrl: "https://gw.example.com/v1", model: "wanx", apiKey: "k-x",
  path: "text2image", body: '{"model":"{{model}}","prompt":"{{prompt}}"}',
  imagePath: "output.results[0].url", auth: "x-api-key",
};
const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3]).toString("base64");
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00]);

const generate = (runtime: ModelRuntime, endpoint: CustomImageEndpoint) => {
  const model = runtime.getModelOfType("image", endpoint.id, endpoint.model)!;
  return runtime.generateImages(model, { input: [{ type: "text", text: "一只猫" }] });
};

describe("自定义生图端点", () => {
  it("注册后进 image 目录并可选，删除后注销", async () => {
    const runtime = await setup();
    syncCustomImageProviders(runtime, [openai]);
    expect(runtime.getModelsOfType("image", openai.id).map(m => m.id)).toEqual(imageModelIds(openai));
    expect((await runtime.getAvailableOfType("image")).map(m => `${m.provider}/${m.id}`)).toEqual(imageModelIds(openai).map(id=>openai.id+"/"+id));
    syncCustomImageProviders(runtime, []);
    expect(runtime.getModelsOfType("image", openai.id)).toEqual([]);
    expect(runtime.getRegisteredProviderIds()).not.toContain(openai.id);
  });

  it("没有 key 的端点不进可选列表", async () => {
    const runtime = await setup();
    syncCustomImageProviders(runtime, [{ ...openai, apiKey: "" }]);
    expect(runtime.getModelsOfType("image", openai.id)).toHaveLength(imageModelIds(openai).length);
    expect(await runtime.getAvailableOfType("image")).toEqual([]);
  });

  it("openai 协议按 /images/generations 发请求并回填 mime", async () => {
    const runtime = await setup();
    syncCustomImageProviders(runtime, [openai]);
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ data: [{ b64_json: PNG }] }), { headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    const result = await generate(runtime, openai);
    expect(result.stopReason).toBe("stop");
    expect(result.output).toEqual([{ type: "image", data: PNG, mimeType: "image/png" }]);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [URL, RequestInit];
    expect(String(url)).toBe("https://api.example.com/v1/images/generations");
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer sk-test");
    expect(JSON.parse(init.body as string)).toEqual({ model: "gpt-image-2", prompt: "一只猫", n: 1 });
  });

  it("template 协议替换模板、转义提示词并下载图片 URL", async () => {
    const runtime = await setup();
    syncCustomImageProviders(runtime, [template]);
    const fetchMock = vi.fn(async (input: unknown) => String(input).endsWith("text2image")
      ? new Response(JSON.stringify({ output: { results: [{ url: "https://cdn.example.com/a.jpg" }] } }), { headers: { "content-type": "application/json" } })
      : new Response(JPEG));
    vi.stubGlobal("fetch", fetchMock);
    const model = runtime.getModelOfType("image", template.id, template.model)!;
    const result = await runtime.generateImages(model, { input: [{ type: "text", text: 'a "quoted" cat' }] });
    expect(result.stopReason).toBe("stop");
    expect(result.output[0]).toEqual({ type: "image", data: JPEG.toString("base64"), mimeType: "image/jpeg" });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [URL, RequestInit];
    expect(String(url)).toBe("https://gw.example.com/v1/text2image");
    expect((init.headers as Record<string, string>)["x-api-key"]).toBe("k-x");
    expect(JSON.parse(init.body as string)).toEqual({ model: "wanx", prompt: 'a "quoted" cat' });
  });

  it("端点报错时给出错误信息而不是抛异常", async () => {
    const runtime = await setup();
    syncCustomImageProviders(runtime, [openai]);
    vi.stubGlobal("fetch", async () => new Response("quota exceeded", { status: 429 }));
    const result = await generate(runtime, openai);
    expect(result.stopReason).toBe("error");
    expect(result.errorMessage).toContain("429");
    expect(result.output).toEqual([]);
  });

  it("取不到图片时按路径报错", async () => {
    const runtime = await setup();
    syncCustomImageProviders(runtime, [openai]);
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ data: [] }), { headers: { "content-type": "application/json" } }));
    const result = await generate(runtime, openai);
    expect(result.stopReason).toBe("error");
    expect(result.errorMessage).toContain("data[0].b64_json");
  });
});

it("uses the Pi OpenRouter catalog and native image API with an independent key",async()=>{
  const runtime=await setup();
  const endpoint={...openai,protocol:"openrouter" as const,model:"openai/gpt-image-2.6-flare"};
  syncCustomImageProviders(runtime,[endpoint]);
  const mock=vi.fn(async()=>new Response(JSON.stringify({data:[{b64_json:PNG,media_type:"image/png"}]})));
  vi.stubGlobal("fetch",mock);
  const result=await generate(runtime,endpoint);
  expect(result.errorMessage).toBeUndefined();
  expect(result.output).toHaveLength(1);
  const [url,init]=mock.mock.calls[0] as unknown as [URL,RequestInit];
  expect(String(url)).toBe("https://api.example.com/v1/images");
  expect(new Headers(init.headers).get("authorization")).toBe("Bearer sk-test");
});

it("forwards ordered references, returns every output and does not retain edits",async()=>{
  const runtime=await setup();
  syncCustomImageProviders(runtime,[openai]);
  const mock=vi.fn(async()=>new Response(JSON.stringify({data:[{b64_json:PNG},{b64_json:PNG}]})));
  vi.stubGlobal("fetch",mock);
  const model=runtime.getModelOfType("image",openai.id,"gpt-image-2.6-flare")!;
  const result=await runtime.generateImages(model,{input:[{type:"text",text:"edit"},{type:"image",mimeType:"image/png",data:PNG}]},{metadata:{openaiImages:{n:2,quality:"high"}}});
  expect(result.output).toHaveLength(2);
  const [url,init]=mock.mock.calls[0] as unknown as [URL,RequestInit];
  expect(String(url)).toBe("https://api.example.com/v1/images/edits");
  expect(JSON.parse(String(init.body))).toEqual({model:model.id,prompt:"edit",n:2,quality:"high",images:[{image_url:"data:image/png;base64,"+PNG}],store:false});
});

it("requests only final images even with an update callback",async()=>{
 const runtime=await setup();
 const endpoint={...openai,baseUrl:"https://api.openai.com/v1"};
 syncCustomImageProviders(runtime,[endpoint]);
 const fetchMock=vi.fn(async()=>Response.json({data:[{b64_json:PNG}]}));
 vi.stubGlobal("fetch",fetchMock);
 const model=runtime.getModelOfType("image",endpoint.id,endpoint.model)!;
 const result=await runtime.generateImages(model,{input:[{type:"text",text:"draw"}]},{metadata:{openaiImages:{n:1}}});
 expect(result.output).toHaveLength(1);
 const [,init]=fetchMock.mock.calls[0] as unknown as [URL,RequestInit];
 const payload=JSON.parse(String(init.body));
 expect(payload).not.toHaveProperty("partial_images");
 expect(payload).not.toHaveProperty("stream");
});

it("does not keep a stale provider key after re-registration",async()=>{
 const runtime=await setup();
 syncCustomImageProviders(runtime,[openai]);
 syncCustomImageProviders(runtime,[{...openai,apiKey:""}]);
 expect(await runtime.getAvailableOfType("image",openai.id)).toEqual([]);
});

describe("image provider presets with the installed Pi runtime",()=>{
 const url="https://assets.example.com/out.png";
 const ref={type:"image" as const,data:PNG,mimeType:"image/png"};
 const uri="data:image/png;base64,"+PNG;
 const cases=[
   ["ark","images/generations",{data:[{url}]},{image:uri,size:"2K"}],
   ["bailian","services/aigc/multimodal-generation/generation",{output:{choices:[{message:{content:[{image:url}]}}]}},{input:{messages:[{role:"user",content:[{image:uri},{text:"draw"}]}]}}],
   ["siliconflow","images/generations",{images:[{url}]},{image_size:"1328x1328"}],
   ["tokenhub","wand/hunyuan-image/generation",{status:"succeeded",choices:[{delta:{image:{url}}}]},{task_type:"image2image",messages:[{role:"user",content:[{type:"image_url",image_url:{url:uri}},{type:"text",text:"draw"}]}]}],
   ["bigmodel","images/generations",{data:[{url}]},{size:"1280x1280"}],
   ["google","interactions",{status:"completed",steps:[{type:"model_output",content:[{type:"image",data:PNG}]}]},{store:false,input:[{type:"text",text:"draw"},{type:"image",mime_type:"image/png",data:PNG}]}],
 ] as const;
 it.each(cases)("routes %s with its own auth and never forwards the key to file storage",async(protocol,pathSuffix,reply,expected)=>{
   const {IMAGE_PRESETS}=await import("../../shared/image-providers");
   const spec=IMAGE_PRESETS[protocol];
   const runtime=await setup();
   const ep={...openai,protocol,baseUrl:spec.url,model:spec.models[0]!};
   syncCustomImageProviders(runtime,[ep]);
   const request=vi.fn(async(target:unknown,_init?:RequestInit)=>String(target)===url?new Response(Buffer.from(PNG,"base64")):Response.json(reply));
   vi.stubGlobal("fetch",request);
   const m=runtime.getModelOfType("image",ep.id,ep.model)!;
   const result=await runtime.generateImages(m,{input:[{type:"text",text:"draw"},...(["siliconflow","bigmodel"].includes(protocol)?[]:[ref])]});
   expect(result.errorMessage).toBeUndefined();
   expect(result.output).toEqual([ref]);
   const [target,init]=request.mock.calls[0]!;
   expect(String(target)).toBe(spec.url+"/"+pathSuffix);
   expect(JSON.parse(String(init?.body))).toMatchObject({...expected,model:ep.model});
   const headers=new Headers(init?.headers);
   if(protocol==="google"){
     expect(headers.get("x-goog-api-key")).toBe(openai.apiKey);
     expect(headers.has("authorization")).toBe(false);
     expect(request).toHaveBeenCalledTimes(1);
   }else{
     expect(headers.get("authorization")).toBe("Bearer "+openai.apiKey);
     expect(request).toHaveBeenCalledTimes(2);
     expect(request.mock.calls[1]?.[1]?.headers).toBeUndefined();
   }
 });
 it("maps chat URLs to the right image service and rejects misleading domains",async()=>{
   const {sharedImageUrl}=await import("../../shared/image-providers");
   expect(sharedImageUrl("bailian","my-chat","https://dashscope.aliyuncs.com/compatible-mode/v1")).toBe("https://dashscope.aliyuncs.com/api/v1");
   expect(sharedImageUrl("bailian","other","https://dashscope.aliyuncs.com.invalid/compatible-mode/v1")).toBeUndefined();
   expect(sharedImageUrl("bailian","qwen-token-plan-cn")).toBeUndefined();
   expect(sharedImageUrl("ark","mine","https://ark.cn-beijing.volces.com/api/v3/")).toBe("https://ark.cn-beijing.volces.com/api/v3");
   expect(sharedImageUrl("google","openai-codex")).toBeUndefined();
 });
 it("checks generation vs editing modes and refuses failed deliveries",async()=>{
   const {imageRequest,imagePayload}=await import("./image-provider-api");
   const options={apiKey:"fixture"};
   expect(imageRequest("bailian","wan2.6-t2i","draw",[],options).body).toMatchObject({parameters:{n:1}});
   expect(()=>imageRequest("bailian","wan2.6-image","edit",[],options)).toThrow("reference");
   expect(imageRequest("bailian","wan2.6-image","edit",[ref],options).body).toMatchObject({parameters:{enable_interleave:false}});
   expect(imageRequest("siliconflow","Qwen/Qwen-Image-Edit-2509","edit",[ref],options).body).toMatchObject({images:[{url:uri}]});
   expect(()=>imageRequest("bigmodel","glm-image","edit",[ref],options)).toThrow("references");
   expect(()=>imagePayload("tokenhub",{status:"failed",choices:[{delta:{image:{url}}}]})).toThrow();
 });
});

it("polls only the original Bailian job until its result and stops at terminal errors",async()=>{
 const {resolveImageTask}=await import("./image-provider-api");
 const state=(task_status:string,task_id="job")=>({output:{task_status,task_id}});
 const query=vi.fn().mockResolvedValueOnce(state("RUNNING")).mockResolvedValueOnce(state("SUCCEEDED"));
 const wait=vi.fn(async()=>{});
 await expect(resolveImageTask(state("PENDING"),query,wait)).resolves.toEqual(state("SUCCEEDED"));
 expect(query.mock.calls).toEqual([["job"],["job"]]);
 await expect(resolveImageTask(state("FAILED"),query,wait)).rejects.toThrow("FAILED");
 await expect(resolveImageTask(state("RUNNING"),async()=>state("SUCCEEDED","other"),wait)).rejects.toThrow("mismatch");
 expect(query).toHaveBeenCalledTimes(2);
});
