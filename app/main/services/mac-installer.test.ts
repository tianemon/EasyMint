import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {execFileSync} from "node:child_process";
import {afterEach,expect,it} from "vitest";
import {finishMacInstalls,prepareMacInstall} from "./mac-installer";
const homes:string[]=[];
afterEach(()=>{for(const home of homes.splice(0))fs.rmSync(home,{recursive:true,force:true});});
const fixture=()=>{
  const home=fs.mkdtempSync(path.join(os.tmpdir(),"em-mac-install-fixture-"));homes.push(home);
  const root=path.join(home,"cache"),app=path.join(home,"EasyMint's Test.app"),zip=path.join(home,"up'date.zip");
  fs.mkdirSync(app);const {script,work}=prepareMacInstall(root,app,zip,"1.2.3");
  const id=path.basename(work).slice(8);return {home,root,app,zip,script,work,id,stage:path.join(home,`.${path.basename(app)}.install-${id}`)};
};
it("never reclaims another version, a legacy backup, or a stage without this transaction's proof",async()=>{
  const f=fixture();fs.mkdirSync(f.stage);fs.mkdirSync(path.join(f.stage,"previous.app"));
  const bak=f.app+".bak";fs.mkdirSync(bak);
  fs.writeFileSync(path.join(f.stage,".easymint-owner"),f.id);fs.writeFileSync(path.join(f.stage,"swapped"),"wrong");
  await finishMacInstalls(f.root,f.app,"1.2.3");expect(fs.existsSync(f.stage)).toBe(true);
  fs.writeFileSync(path.join(f.stage,"swapped"),f.id);await finishMacInstalls(f.root,f.app,"1.1.0");
  expect(fs.existsSync(f.stage)).toBe(true);
  await finishMacInstalls(f.root,f.app,"1.2.3");expect(fs.existsSync(f.stage)).toBe(false);expect(fs.existsSync(f.work)).toBe(false);
  expect(fs.existsSync(bak)).toBe(true);
});
it("expires only tagged, failed attempts without recovery material",async()=>{
  const f=fixture(),other=path.join(f.root,"anything");fs.mkdirSync(other);
  await finishMacInstalls(f.root,f.app,"1.0.0");expect(fs.existsSync(f.work)).toBe(true);
  await finishMacInstalls(f.root,f.app,"1.0.0",Date.now()+9*86400_000);expect(fs.existsSync(f.work)).toBe(false);expect(fs.existsSync(other)).toBe(true);
});
it.skipIf(process.platform!=="darwin")("real bash/ditto on temporary dummy bundles waits for the actual target launch before retirement",async()=>{
  const f=fixture(),payload=path.join(f.home,"EasyMint.app"),bin=path.join(f.home,"bin");fs.mkdirSync(bin);
  for(const cmd of ["open","sleep"])fs.writeFileSync(path.join(bin,cmd),"#!/bin/sh\nexit 0\n",{mode:0o700});
  for(const [app,version] of [[f.app,"1.0.0"],[payload,"1.2.3"]]){
    const contents=path.join(app,"Contents");fs.mkdirSync(contents,{recursive:true});
    fs.writeFileSync(path.join(contents,"Info.plist"),`<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>com.test.fixture</string><key>CFBundleShortVersionString</key><string>${version}</string></dict></plist>`);
  }
  execFileSync("/usr/bin/ditto",["-c","-k","--keepParent",payload,f.zip]);
  execFileSync("/bin/bash",[f.script],{env:{...process.env,PATH:bin+":/usr/bin:/bin"}});
  expect(fs.readFileSync(path.join(f.app,"Contents/Info.plist"),"utf8")).toContain("1.2.3");
  expect(fs.existsSync(path.join(f.stage,"previous.app"))).toBe(true);expect(fs.existsSync(f.zip)).toBe(true);
  await finishMacInstalls(f.root,f.app,"1.2.3");expect(fs.existsSync(f.work)).toBe(false);
});

it("expires a dead pre-swap stage but preserves a live installer or an unidentified recovery item",async()=>{
  const f=fixture(),later=Date.now()+9*86400_000;
  fs.mkdirSync(f.stage);fs.mkdirSync(path.join(f.stage,"next.app"));fs.writeFileSync(path.join(f.stage,".easymint-owner"),f.id);
  fs.writeFileSync(path.join(f.work,"pid"),String(process.pid));
  await finishMacInstalls(f.root,f.app,"1.0.0",later);expect(fs.existsSync(f.stage)).toBe(true);
  fs.rmSync(path.join(f.work,"pid"));fs.writeFileSync(path.join(f.stage,"hold"),"diagnostics");
  await finishMacInstalls(f.root,f.app,"1.0.0",later);expect(fs.existsSync(f.stage)).toBe(true);
  fs.rmSync(path.join(f.stage,"hold"));await finishMacInstalls(f.root,f.app,"1.0.0",later);
  expect(fs.existsSync(f.stage)).toBe(false);expect(fs.existsSync(f.work)).toBe(false);
});
