import {describe,it,expect} from "vitest";
import {inspectMiBoUpdate,newerMiBoRelease,readMiBoRelease} from "./mibo-host-update";
import type {MiBoDeployment} from "./mibo-deployment";
import type {MiBoLinkStatus,MiBoHostRuntime} from "../../shared/mibo-runtime";
const link:MiBoLinkStatus={instanceId:"current",address:"https://example.invalid",mode:"remote",state:"connected",access:{manage:true,projects:false,editRole:false}};
const runtime:MiBoHostRuntime={version:"1.9.8",hosting:"standalone",platform:"linux",listenScope:"network",deploymentMode:"cloud"};
const record:MiBoDeployment={id:"receipt",instanceId:"current",address:link.address,server:{host:"example.invalid",platform:"linux"},state:"connected",version:"1.7.0"};
describe("MiBo update discovery",()=>{
  it.each([
    ["1.10.0","1.9.9",true],["2.0.0","1.99.99",true],["1.8.0","1.8.1",false],
    ["1.8.0-aaaaaaaaaaaa","1.8.0-bbbbbbbbbbbb",false],["1.8.0","1.8.0-aaaaaaaaaaaa",false],
    ["1.8.0","dev",false],["2.0.0-beta","1.0.0",false],
  ] as const)("compares %s vs %s", (a,b,expected)=>expect(newerMiBoRelease(a,b)).toBe(expected));
  const check=(l=link,r:MiBoHostRuntime|undefined=runtime,d:MiBoDeployment|undefined=record)=>inspectMiBoUpdate(l,r,"1.10.0",true,d);
  it("needs no service, connection scan or install when unconfigured",()=>expect(inspectMiBoUpdate({state:"unconfigured"},undefined,"1.10.0",true)).toBeUndefined());
  it("keeps dormant deployments and offline targets distinct from absent",()=>{
    expect(check({state:"unconfigured"})?.detail).toBe("mibo.update.saved");expect(check({...link,state:"offline"})?.available).toBeUndefined();
  });
  it("only permits an authenticated matching Linux manager receipt",()=>{
    expect(check()?.actionable).toBe(true);
    for(const d of [{...record,instanceId:"previous"},{...record,address:"https://other.invalid"},{...record,state:"failed" as const},{...record,server:{host:"host",platform:"windows" as const}}])
      expect(check(link,runtime,d)?.actionable).toBe(false);
    expect(check({...link,access:undefined})?.actionable).toBe(false);
    expect(check(link,{...runtime,hosting:"easymint"})?.available).toBeUndefined();
  });
  it("never treats an old receipt or missing bundle as release proof",()=>{
    expect(check(link,{...runtime,version:undefined})?.available).toBeUndefined();
    expect(inspectMiBoUpdate(link,runtime,"1.10.0",false,record)?.available).toBeUndefined();
  });
});

it("never offers a preview on the stable channel; orders explicit RC versions",()=>{
  expect(newerMiBoRelease("1.9.0-rc.1","1.8.0")).toBe(false);
  expect(newerMiBoRelease("1.9.0-rc.1","1.8.0",true)).toBe(true);
  expect(newerMiBoRelease("1.9.0-rc.10","1.9.0-rc.9",true)).toBe(true);
  expect(newerMiBoRelease("1.9.0-rc.1","1.9.0",true)).toBe(false);
});


it("accepts only a local complete, well-formed release manifest plus archive",async()=>{
  const {mkdtempSync,writeFileSync,rmSync}=await import("node:fs"),{tmpdir}=await import("node:os");
  const dir=mkdtempSync(tmpdir()+"/em-host-release-"),file=dir+"/manifest",archive=dir+"/archive";
  try {
    const good={schema:1,version:"1.9.0",sha256:"a".repeat(64)};
    writeFileSync(file,JSON.stringify(good));expect(readMiBoRelease(file,archive)).toBeUndefined();
    writeFileSync(archive,"x");expect(readMiBoRelease(file,archive)).toEqual(good);
    for(const bad of ["{",JSON.stringify({...good,sha256:"bad"}),JSON.stringify({...good,version:"1.9.0-unknown"})]){
      writeFileSync(file,bad);expect(readMiBoRelease(file,archive)).toBeUndefined();
    }
  } finally {rmSync(dir,{recursive:true,force:true});}
});
