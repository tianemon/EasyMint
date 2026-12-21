import {execFileSync} from "node:child_process";
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,symlinkSync,readlinkSync,readdirSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {expect,it} from "vitest";

it.skipIf(process.platform==="win32").each(["ok","install-new","bad-package","restart-fails","custom-launcher"] as const)("preserves the existing Linux systemd unit, configuration and enable state: %s",scenario=>{
  const home=mkdtempSync(path.join(tmpdir(),"em-mibo-update-")),base=path.join(home,".local/share/easymint-mibo");
  const unit=path.join(home,".config/systemd/user/easymint-mibo.service"),envFile=path.join(home,".config/easymint-mibo/service.env");
  const version="1.9.0-rc.1",id=version+"-0123456789ab",candidate=path.join(base,"versions",id),old=path.join(base,"versions/old");
  const pkg=path.join(home,"pkg"),bin=path.join(home,"bin");
  const file=(p:string,s:string,mode=0o600)=>{mkdirSync(path.dirname(p),{recursive:true});writeFileSync(p,s,{mode});};
  try {
    const installer=readFileSync("resources/mibo/install.sh","utf8");file(path.join(pkg,"install.sh"),installer,0o700);
    file(path.join(pkg,"version"),version);file(path.join(pkg,"runtime-id"),id);
    const staged=scenario==="install-new";
    file(path.join(old,"mibo"),"#!/bin/sh\n",0o700);file(path.join(staged?pkg:candidate,"mibo"),"#!/bin/sh\n",0o700);
    file(path.join(staged?pkg:candidate,"mibo-host.cjs"),`process.exit(process.argv[2] === "check-runtime" && ${scenario!=="bad-package"} ? 0 : 1)`);
    if(staged){
      for(const name of ["resources/fixture","scripts/fixture","package.json","package-lock.json"])file(path.join(pkg,name),"{}");
      file(path.join(pkg,"runtime-components.json"),JSON.stringify({workerVersion:version,guardVersion:"1.0.0"}));
      file(path.join(pkg,"install-runtime.cjs"),`require(require("node:path").join(__dirname,"runtime-components.json"));`);
    }
    symlinkSync(old,path.join(base,"current"));
    file(unit,"# user-preserved custom TLS configuration, not the new packaged service template\n");
    file(envFile,"MY_CONFIG=keep\n");
    file(path.join(bin,"systemctl"),'#!/bin/sh\necho "$*" >> "$HOME/calls"\ncase "$*" in\n*FragmentPath*) echo "$HOME/.config/systemd/user/easymint-mibo.service";;\n*ExecStart*) if [ "$SCENARIO" = custom-launcher ]; then echo "path=/custom/launcher ;"; else echo "{ path=$HOME/.local/share/easymint-mibo/current/mibo ; }"; fi;;\n*restart*) if [ "$SCENARIO" = restart-fails ] && [ "$(readlink "$HOME/.local/share/easymint-mibo/current")" != "$HOME/.local/share/easymint-mibo/versions/old" ]; then exit 1; fi;;\nesac\n',0o700);
    file(path.join(bin,"loginctl"),"#!/bin/sh\necho yes\n",0o700);
    // macOS mv lacks GNU -T. Emulate only the installer's atomic source-to-target move.
    file(path.join(bin,"mv"),'#!/bin/sh\ncase "$1" in -T|-Tf) ;; *) exit 91;; esac\nexec node -e \'require("fs").renameSync(process.argv[1],process.argv[2])\' "$2" "$3"\n',0o700);
    const run=()=>execFileSync("/bin/sh",[path.join(pkg,"install.sh"),version],{env:{HOME:home,PATH:bin+":"+process.env.PATH,
      EASYMINT_MIBO_UPDATE_ONLY:"1",SCENARIO:scenario},stdio:"pipe"});
    const succeeds=scenario==="ok"||staged;
    if(succeeds)run();else expect(run).toThrow();
    expect(readlinkSync(path.join(base,"current"))).toBe(succeeds?candidate:old);
    if(staged){
      expect(JSON.parse(readFileSync(path.join(candidate,"runtime-components.json"),"utf8"))).toMatchObject({workerVersion:version,guardVersion:"1.0.0"});
      expect(readdirSync(base).some(name=>name.startsWith(".install."))).toBe(false);
    }
    expect(readFileSync(unit,"utf8")).toContain("user-preserved");expect(readFileSync(envFile,"utf8")).toBe("MY_CONFIG=keep\n");
    expect(readFileSync(path.join(home,"calls"),"utf8")).not.toMatch(/daemon-reload|--user (?:enable|disable)/);
    if (scenario==="bad-package") expect(readFileSync(path.join(home,"calls"),"utf8")).not.toContain("--user restart");
  } finally {rmSync(home,{recursive:true,force:true});}
});
