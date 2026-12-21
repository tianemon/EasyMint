import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { linuxMiBoSshStage } from "./mibo-ssh-stage";

it.skipIf(process.platform==="win32")("recovers only its interrupted SSH stage on the next deployment, never one in use or redirected",async()=>{
  const root=mkdtempSync(path.join(os.tmpdir(),"mibo-ssh-stage-"));
  const tools=path.join(root,"bin"),spool=path.join(root,".cache","easymint-mibo-ssh-v1"),stage=path.join(spool,"payload");
  const temp=path.join(root,"tmp"),saved=path.join(root,"other");
  for(const dir of [tools,temp,saved])mkdirSync(dir);
  const env={...process.env,HOME:root,TMPDIR:temp,PATH:tools+":"+process.env.PATH};
  const run=(body:string)=>spawnSync("/bin/sh",["-c",linuxMiBoSshStage+body],{env,encoding:"utf8"});
  let child:ReturnType<typeof spawn>|undefined;
  try{
    if(process.platform==="darwin"){
      // Linux flock and stat flags; real kernel lock on the parent's inherited descriptor.
      for(const [name,script] of [["flock",`#!/usr/bin/perl
open(my $fh,"<&=9") or die; exit(flock($fh,6)?0:1);
`],["stat",'#!/bin/sh\nexec /usr/bin/stat -f %d:%i "$3"\n']]){
        const file=path.join(tools,name);writeFileSync(file,script);chmodSync(file,0o700);
      }
    }
    child=spawn("/bin/sh",["-c",linuxMiBoSshStage+'printf partial > bundle.tar.gz; printf ready; read answer'],{env,stdio:["pipe","pipe","pipe"]});
    expect(String((await once(child.stdout!,"data"))[0])).toBe("ready");
    expect(run(":").status).not.toBe(0);
    expect(readFileSync(path.join(stage,"bundle.tar.gz"),"utf8")).toBe("partial");
    const closed=once(child,"close");child.kill("SIGKILL");await closed;
    expect(run('test ! -e bundle.tar.gz; pwd').stdout.trim()).toBe(stage);
    expect(existsSync(stage)).toBe(false);
    writeFileSync(path.join(saved,"mine"),"keep");symlinkSync(saved,stage);
    expect(run('test "$PWD" != "$spool/payload"; printf ok').stdout).toBe("ok");
    expect(readFileSync(path.join(saved,"mine"),"utf8")).toBe("keep");
  }finally{child?.kill();rmSync(root,{recursive:true,force:true});}
},30000);
