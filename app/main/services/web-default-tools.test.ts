import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { WEB_ACCESS_PROVIDER_NAMES, WEB_ACCESS_PROVIDERS, WEB_KEY_URLS } from "../../shared/web-access";
import { setMiBoWebSettingsRoot } from "./api-clients";
import { createWebTools } from "./builtin-mcp";
import { Store } from "./store";

vi.mock("electron",()=>({app:{isPackaged:false}}));
vi.mock("./pi-sdk",()=>({ getDefineToolFn:async()=> (tool:unknown)=>tool }));

it.each(["project","mibo"])("keeps %s web tools callable through key changes without sending unconfigured requests",async scope=>{
  const root=mkdtempSync(join(tmpdir(),"em-default-web-"));
  const request=vi.fn(async()=>Response.json({results:[]}));
  vi.stubEnv("EASYMINT_HOME",root);
  vi.stubGlobal("fetch",request);
  try {
    const store=new Store(scope==="mibo"?join(root,"mintbot"):root);
    if(scope==="mibo")setMiBoWebSettingsRoot(store.getDataDir());
    const tools=await createWebTools();
    const call=(name:string)=>tools.find(tool=>tool.name===name)!.execute("id",
      name==="web_search"?{query:"查询示例"}:{url:"https://example.org"},undefined,undefined,{} as never);
    const check=async(name:string,provider:string)=>{
      const result=await call(name);
      expect(result).toMatchObject({isError:true});
      const text=JSON.stringify(result.content);
      expect(text).toContain(provider+" API Key 未配置");
      for(const url of Object.values(WEB_KEY_URLS))expect(text).toContain(url);
      expect(text).toContain(scope==="mibo"?"MiBo → 模型与工具 → 联网服务":"EasyMint → 模型 → 模型能力增强 → 联网能力");
      expect(text.includes("手机：MiBo 设置")).toBe(scope==="mibo");
      expect(text).not.toContain("fixture-token");
    };
    await check("web_search","Tavily");
    await check("web_fetch","Tavily");
    for(const provider of WEB_ACCESS_PROVIDERS){
      store.updateWebAccessSettings({action:"select",provider});
      await check("web_search",WEB_ACCESS_PROVIDER_NAMES[provider]);
    }
    expect(request).not.toHaveBeenCalled();
    store.updateWebAccessSettings({action:"select",provider:"tavily"});
    store.updateWebAccessSettings({action:"saveKey",provider:"tavily",key:"fixture-token"});
    expect(await call("web_search")).toMatchObject({isError:false});
    store.updateWebAccessSettings({action:"saveKey",provider:"tavily",key:""});
    await check("web_search","Tavily");
    store.updateWebAccessSettings({action:"selectFetch",provider:"off"});
    expect((await createWebTools()).map(t=>t.name)).toEqual(["web_search"]);
    expect(JSON.stringify(await call("web_fetch"))).toContain("已关闭");
    expect(request).toHaveBeenCalledTimes(1);
  } finally {
    setMiBoWebSettingsRoot(undefined);
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    rmSync(root,{recursive:true,force:true});
  }
});
