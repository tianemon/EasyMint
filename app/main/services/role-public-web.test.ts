import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { webFetch, webSearch } from "./api-clients";
vi.mock("electron",()=>({app:{isPackaged:false}}));

it("materials fetching requires the configured provider and never falls back to a machine-local request", async()=>{
  const dir=mkdtempSync(path.join(tmpdir(),"em-role-web-"));
  const request=vi.fn(async()=>new Response(JSON.stringify({results:[]}),{status:200}));
  vi.stubEnv("EASYMINT_HOME",dir);
  vi.stubGlobal("fetch",request);
  try{
    const url="https://example.org/guide";
    await expect(webFetch({url},undefined,true)).rejects.toThrow("未配置");
    expect(request).not.toHaveBeenCalled();
    writeFileSync(path.join(dir,"em-settings.json"),JSON.stringify({capabilities:{web:{apiKey:"local-fixture"}}}));
    await expect(webFetch({url:"http://localhost/fixture"},undefined,true)).rejects.toThrow("公开");
    expect(request).not.toHaveBeenCalled();
    await expect(webFetch({url},undefined,true)).rejects.toThrow("未取得");
    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith("https://api.tavily.com/extract",expect.objectContaining({redirect:"error"}));
  }finally{vi.unstubAllEnvs();vi.unstubAllGlobals();rmSync(dir,{recursive:true,force:true});}
});

it("returns search evidence with its source for both native and legacy snippet fields", async () => {
  const dir = mkdtempSync(path.join(tmpdir(),"em-search-evidence-"));
  vi.stubEnv("EASYMINT_HOME",dir);
  vi.stubGlobal("fetch",vi.fn(async () => Response.json({results:[
    {title:"Current",url:"https://example.org/current",content:"Current evidence"},
    {title:"Legacy",url:"https://example.org/old",snippet:"Legacy evidence"},
  ]})));
  try {
    writeFileSync(path.join(dir,"em-settings.json"),JSON.stringify({capabilities:{web:{apiKey:"fixture"}}}));
    const result = await webSearch({query:"fixture"},undefined,true);
    expect(result).toMatch(/current\s+Current evidence/u);
    expect(result).toMatch(/old\s+Legacy evidence/u);
  } finally { vi.unstubAllEnvs(); vi.unstubAllGlobals(); rmSync(dir,{recursive:true,force:true}); }
});
