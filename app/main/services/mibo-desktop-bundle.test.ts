import {afterEach,beforeEach,expect,it} from "vitest";
import {createServer} from "node:http";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {readDesktopMiBoBundle,uploadDesktopMiBoBundle} from "./mibo-desktop-bundle";
import {miBoBundleInstanceHeader,miBoBundleOfferHeader} from "../../shared/mibo-host-update";

const bytes=Buffer.from([31,139,8,7,6,5,4,3,2,1]);
const manifest={schema:2 as const,version:"0.2.2",sha256:"a".repeat(64),size:bytes.length};
const connection={url:"http://127.0.0.1",instanceId:"123e4567-e89b-42d3-a456-426614174000",deviceId:"fixture",credential:"fixture-client",deviceCredential:"fixture-device"};
let dir:string;
const archive=()=>path.join(dir,"mibo-deploy.tar.gz");
beforeEach(()=>{
  dir=mkdtempSync(path.join(tmpdir(),"mibo-bundle-desktop-"));
  writeFileSync(archive(),bytes);
});
afterEach(()=>rmSync(dir,{recursive:true,force:true}));

it("adds the exact archive size to the existing release manifest and refuses invalid metadata",()=>{
  expect(readDesktopMiBoBundle(dir,manifest)).toEqual({manifest,archive:archive()});
  expect(readDesktopMiBoBundle(dir,undefined)).toBeUndefined();
  expect(readDesktopMiBoBundle(dir,{...manifest,version:"0.2.3-placeholder"})).toBeUndefined();
  expect(readDesktopMiBoBundle(dir,{...manifest,sha256:"b".repeat(63)})).toBeUndefined();
  writeFileSync(archive(),"");
  expect(readDesktopMiBoBundle(dir,manifest)).toBeUndefined();
});

it("sends binary bytes to the paired endpoint with both credentials and no path or URL from the client payload",async()=>{
  const payload=readDesktopMiBoBundle(dir,manifest)!;
  let wire:{method?:string;url?:string;length?:string;contentType?:string;credential?:string;device?:string|string[];instance?:string|string[];offer?:string|string[];body:Buffer}|undefined;
  const server=createServer((request,response)=>{
    const body:Buffer[]=[];
    request.on("data",chunk=>body.push(chunk));
    request.on("end",()=>{
      const h=request.headers;
      wire={method:request.method,url:request.url,length:h["content-length"],contentType:h["content-type"],credential:h.authorization,
        device:h["x-easymint-update-device"],instance:h[miBoBundleInstanceHeader],offer:h[miBoBundleOfferHeader],body:Buffer.concat(body)};
      response.end(JSON.stringify({result:{phase:"preparing"}}));
    });
  });
  await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
  try{
    const {port}=server.address() as {port:number};
    const target={...connection,url:connection.url+":"+port};
    const sent:Array<[number,number]>=[];
    await expect(uploadDesktopMiBoBundle(target,payload,new AbortController().signal,(written,total)=>sent.push([written,total]))).resolves.toEqual({phase:"preparing"});
    expect(sent).toEqual([[bytes.length,bytes.length]]);
    expect(wire).toEqual({method:"PUT",url:"/host-update/bundle",length:String(bytes.length),contentType:"application/octet-stream",
      credential:"Bearer "+connection.credential,device:connection.deviceCredential,instance:connection.instanceId,
      offer:Buffer.from(JSON.stringify(manifest)).toString("base64url"),body:bytes});
    writeFileSync(archive(),"changed outside the inspected resource");
    await expect(uploadDesktopMiBoBundle(target,payload,new AbortController().signal)).rejects.toThrow("部署包已变化");
  } finally {await new Promise<void>(resolve=>server.close(()=>resolve()));}
});
