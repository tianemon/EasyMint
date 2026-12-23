import {afterEach,expect,it,vi} from "vitest";
import {webSearch} from "./api-clients";
vi.mock("../utils/paths",()=>({emHome:()=>"/fixture/unused"}));
vi.mock("./em-settings-schema",()=>({readWebAccessSettings:()=>({provider:"deepseek",keys:{deepseek:"fixture"}})}));
afterEach(()=>vi.unstubAllGlobals());
it("passes the requested count to the selected adapter and surfaces provider errors",async()=>{
  const request=vi.fn<typeof fetch>(async()=>Response.json({error:{message:"invalid count"}},{status:400}));
  vi.stubGlobal("fetch",request);
  await expect(webSearch({query:"fixture",max_results:25})).resolves.toHaveProperty("error");
  expect(JSON.parse(String(request.mock.calls[0]![1]?.body))).toMatchObject({count:25});
  await expect(webSearch({query:"fixture",max_results:0})).resolves.toHaveProperty("error");
  expect(request).toHaveBeenCalledOnce();
});
