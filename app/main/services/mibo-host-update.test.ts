import {describe,it,expect} from "vitest";
import {canOfferBundledMiBoUpdate,inspectMiBoUpdate,newerMiBoRelease,readMiBoRelease} from "./mibo-host-update";
import type {MiBoDeployment} from "./mibo-deployment";
import {miBoHostRuntime,type MiBoLinkStatus,type MiBoHostRuntime} from "../../shared/mibo-runtime";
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
    const good={schema:2,version:"0.2.1",sha256:"a".repeat(64)};
    writeFileSync(file,JSON.stringify(good));expect(readMiBoRelease(file,archive)).toBeUndefined();
    writeFileSync(archive,"x");expect(readMiBoRelease(file,archive)).toEqual(good);
    for(const bad of ["{",JSON.stringify({...good,schema:1,version:"1.10.1"}),JSON.stringify({...good,sha256:"bad"}),JSON.stringify({...good,version:"1.9.0-unknown"})]){
      writeFileSync(file,bad);expect(readMiBoRelease(file,archive)).toBeUndefined();
    }
  } finally {rmSync(dir,{recursive:true,force:true});}
});

describe("independent MiBo releases", () => {
  const offer = (version: string, candidate = "0.2.1", preview = false) =>
    inspectMiBoUpdate(link, miBoHostRuntime.parse({ ...runtime, version }), candidate, true, record, undefined, preview);
  it.each(["1.8.0", "1.9.0", "1.9.1", "1.10.0", "1.10.1", "1.10.0-d8907ef31ec2"])("migrates confirmed EM-derived %s", version => {
    expect(offer(version)).toMatchObject({current:version, available:"0.2.1", actionable:true});
    expect(offer(version, "0.2.0")?.available).toBeUndefined();
    expect(offer(version, "0.2.1-dev.1")?.available).toBeUndefined();
  });
  it.each(["1.7.0", "1.10.2", "1.10.99", "1.11.0", "2.0.0", "1.10.1-rc.1", "mibo/1.10.0", "mibo/0.2.2"])("does not migrate %s", version => {
    expect(offer(version)?.available).toBeUndefined();
  });
  it("keeps old clients from comparing service and desktop versions; presents plain versions to current clients", () => {
    const wire = "mibo/0.2.1";
    expect(newerMiBoRelease("1.10.1",wire)).toBe(false);
    expect(offer(wire)).toMatchObject({current:"0.2.1", actionable:false, detail:"mibo.update.current"});
    expect(offer(wire, "0.2.2")).toMatchObject({current:"0.2.1", available:"0.2.2", actionable:true});
  });
  it("orders explicit preview numbers and promotes to stable without leaking builds into stable checks", () => {
    expect(offer("mibo/0.2.1-dev.9","0.2.1-dev.10",true)?.actionable).toBe(true);
    expect(offer("mibo/0.2.1-dev.10","0.2.1-rc.1",true)?.actionable).toBe(true);
    expect(offer("mibo/0.2.1-rc.1")?.actionable).toBe(true);
    expect(offer("mibo/0.2.1-rc.1","0.2.1-dev.99",true)?.actionable).toBe(false);
    expect(offer("mibo/0.2.1","0.2.2-rc.1")?.actionable).toBe(false);
    expect(offer("mibo/0.2.1","0.2.1-rc.2",true)?.actionable).toBe(false);
  });
});


describe("bundled updates from development clients", () => {
  const dev = {packaged: false, desktopVersion: "1.10.0", explicitlyStaged: false};
  const installed = miBoHostRuntime.parse({...runtime, version: "mibo/0.2.1-dev.2"});
  const offer = (candidate: string, origin: typeof dev, preview = false) =>
    inspectMiBoUpdate(link, installed, candidate, true, record, undefined, preview, canOfferBundledMiBoUpdate(candidate, origin));
  it("does not offer locally generated stable-looking archives, including from packaged DEV/RC", () => {
    for (const source of [dev, {...dev, packaged:true, desktopVersion:"1.10.2-dev.1"}, {...dev, packaged:true, desktopVersion:"1.10.2-rc.1"}]) {
      expect(offer("0.2.1", source, true)).toMatchObject({current:"0.2.1-dev.2", actionable:false});
      expect(offer("0.2.1", source, true)?.available).toBeUndefined();
      expect(offer("0.2.2", source, true)?.available).toBeUndefined();
    }
  });
  it("keeps explicitly numbered previews, stable-release promotion and staged update rehearsals", () => {
    expect(offer("0.2.1-dev.2", dev, true)?.available).toBeUndefined();
    expect(offer("0.2.1-dev.3", dev, true)?.available).toBe("0.2.1-dev.3");
    expect(offer("0.2.1-dev.3", dev)?.available).toBeUndefined();
    expect(offer("0.2.1", {...dev, explicitlyStaged:true})?.available).toBe("0.2.1");
    expect(offer("0.2.1", {...dev, packaged:true})?.available).toBe("0.2.1");
  });
});
