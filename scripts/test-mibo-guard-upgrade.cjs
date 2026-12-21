// Real isolated packaged MiBo launcher, guard, worker, pairing, local receive-only
// WebSocket and bundled update. Does not start the installed EasyMint or MiBo.
const assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path"),os=require("node:os"),cp=require("node:child_process");
const {createInterface}=require("node:readline"),{setTimeout:delay}=require("node:timers/promises");
const {WebSocket}=require("ws");
const {miboHostOptions}=require("./build.cjs"),{packageMiBo}=require("./package-mibo.cjs");
const release=require("../resources/mibo/release.json");

async function main(){
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),"em-mibo-guard-proof-"));
  const data=path.join(temp,"instance"),root=path.resolve(__dirname,".."),trace=path.join(temp,"processes.jsonl");
  const hold=path.join(temp,"hold-new-worker"),holdGuard=path.join(temp,"hold-new-guard"),reject=path.join(temp,"reject-guard"),
    pointer=path.join(temp,"reject-guard-commit"),preload=path.join(temp,"witness.cjs");
  const officialIndex=process.argv.indexOf("--public-baseline");
  const official=officialIndex>=0?process.argv[officialIndex+1]:undefined;
  const recoveryOnly=process.argv.includes("--service-recovery");
  const legacyIndex=process.argv.indexOf("--legacy-split-baseline");
  const legacySplit=legacyIndex>=0?process.argv[legacyIndex+1]:undefined;
  const rejectWorker=path.join(temp,"reject-worker");
  const hardCut=process.argv.includes("--hard-cut")&&process.platform!=="win32",pointerError=process.argv.includes("--pointer-eio");

  const combined=process.argv.includes("--combined"),workerOnlyVersion=combined?release.version+"-dev.10000":release.version;
  const directTls=process.argv.includes("--direct-tls");
  const key=path.join(temp,"key.pem"),cert=path.join(temp,"cert.pem");
  let certificate;
  const holdCold=path.join(temp,"hold-cold-worker");
  const runtime=process.argv.includes("--electron")?require("electron"):process.execPath;
  const sockets=new Set();let running,logs="";
  const from=recoveryOnly?"0.2.3-dev.9999":release.version+"-dev.9999",initialGuard=release.guardVersion;
  const [major,minor,patch]=initialGuard.split(".").map(Number),nextGuard=`${major}.${minor}.${patch+1}`,badGuard=`${major}.${minor}.${patch+2}`;
  try{
    if(directTls){
      cp.execFileSync("openssl",["req","-x509","-newkey","rsa:2048","-nodes","-days","1","-subj","/CN=127.0.0.1",
        "-addext","subjectAltName=IP:127.0.0.1","-keyout",key,"-out",cert],{stdio:"pipe",timeout:10_000});
      certificate=fs.readFileSync(cert);
    }
    fs.writeFileSync(preload,`const fs=require("node:fs"),path=require("node:path"),file=process.argv[1];
const role=process.argv[2];
if(file&&path.basename(file)==="mibo-host.cjs"&&(role==="serve"||role==="mibo-update-guard")){
  const directory=path.dirname(file),meta=path.join(directory,"runtime-components.json");
  const version=fs.existsSync(meta)?JSON.parse(fs.readFileSync(meta,"utf8")).guardVersion:${JSON.stringify(initialGuard)};
  fs.appendFileSync(${JSON.stringify(trace)},JSON.stringify({pid:process.pid,role,version,worker:process.env.EASYMINT_MIBO_SUPERVISED==="1"})+"\\n");
  if(role==="serve"&&process.env.EASYMINT_MIBO_SUPERVISED==="1"&&fs.existsSync(${JSON.stringify(rejectWorker)}))process.exit(73);
  if(role==="serve"&&process.env.EASYMINT_MIBO_SUPERVISED==="1"&&fs.existsSync(${JSON.stringify(holdCold)})){
    const deadline=Date.now()+20_000;
    while(fs.existsSync(${JSON.stringify(holdCold)})&&Date.now()<deadline)Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,25);
  }
  if(role==="mibo-update-guard"&&fs.existsSync(${JSON.stringify(reject)})&&fs.readFileSync(${JSON.stringify(reject)},"utf8")===version)process.exit(73);
  if(role==="mibo-update-guard"&&fs.existsSync(${JSON.stringify(holdGuard)})&&fs.readFileSync(${JSON.stringify(holdGuard)},"utf8")===version){
    const deadline=Date.now()+50_000;
    while(fs.existsSync(${JSON.stringify(holdGuard)})&&Date.now()<deadline)Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,50);
  }
  if(role==="serve"&&process.env.EASYMINT_MIBO_SUPERVISED==="1"&&process.argv.includes(${JSON.stringify(workerOnlyVersion)})){
    const crashMarker=path.join(${JSON.stringify(temp)},"crashed-once");
    if(!fs.existsSync(crashMarker)){
      const send=process.send;
      process.send=function(message,...args){
        if(message?.type==="mibo-host/ready"){
          fs.writeFileSync(crashMarker,"1");
          setTimeout(()=>process.exit(73),100);
        }
        return send.call(this,message,...args);
      };
    }
    const until=Date.now()+35_000;
    while(fs.existsSync(${JSON.stringify(hold)})&&Date.now()<until)Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,50);
  }
}
const rename=fs.renameSync;
fs.renameSync=function(from,to){
  if(String(to).endsWith("guard-state.json")&&fs.existsSync(${JSON.stringify(pointer)})){
    const state=JSON.parse(fs.readFileSync(from,"utf8"));
    if(!state.pending&&state.lastCommit?.guardVersion===${JSON.stringify(badGuard)}){
      fs.unlinkSync(${JSON.stringify(pointer)});throw Object.assign(Error("simulated guard pointer EIO"),{code:"EIO"});
    }
  }
  return rename.apply(this,arguments);
};`);
    async function build(name,worker,guard,packageIt){
      const dir=path.join(temp,name),entry=path.join(dir,"mibo-host.cjs");fs.mkdirSync(dir);
      const opts=miboHostOptions({outfile:entry});
      opts.define.__MIBO_BUILD_VERSION__=JSON.stringify(worker);opts.define.__MIBO_GUARD_VERSION__=JSON.stringify(guard);
      await require("esbuild").build(opts);
      if(!packageIt){fs.symlinkSync(path.join(root,"node_modules"),path.join(dir,"node_modules"),"junction");return entry;}
      const file=await packageMiBo(entry,worker,guard),bytes=fs.readFileSync(file);
      return {bytes,manifest:{...JSON.parse(fs.readFileSync(path.join(dir,"mibo-release.json"),"utf8")),size:bytes.length}};
    }
    const base=await build("anchor",from,initialGuard,false);
    const worker=recoveryOnly?undefined:await build("worker",workerOnlyVersion,initialGuard,true);
    const guard=recoveryOnly?undefined:await build("guard",release.version,nextGuard,true);
    const bad=recoveryOnly?undefined:await build("bad",release.version,badGuard,true);
    const env={...(runtime!==process.execPath?{ELECTRON_RUN_AS_NODE:"1"}:{}),PATH:process.env.PATH,HOME:temp,USERPROFILE:temp,SystemRoot:process.env.SystemRoot,NODE_OPTIONS:"--require "+JSON.stringify(preload),
      npm_config_cache:process.env.npm_config_cache||path.join(os.homedir(),".npm"),npm_config_offline:"true",npm_config_audit:"false"};
    async function start(port=0,expected="worker-starting",entry=base){
      if(expected)fs.writeFileSync(holdCold,"block until the boot status arrives");
      const stages=[];

      const child=cp.spawn(runtime,[entry,"serve","--root",data,"--port",String(port),"--bootstrap","true","--resources",path.join(root,"resources"),...(directTls?["--host","0.0.0.0","--cert",cert,"--key",key]:[])],
        {env,stdio:["pipe","pipe","pipe","ipc"],detached:hardCut});
      const closed=new Promise(resolve=>{child.once("exit",resolve);child.once("close",resolve);});running={child,closed};
      child.stderr.on("data",data=>{logs=(logs+String(data)).slice(-6_000);});
      const onBoot=message=>{
        if(message.type!=="mibo-boot/status")return;
        assert.deepEqual(Object.keys(message).sort(),["state","type"]);
        stages.push(message.state);
        if(message.state===expected)fs.rmSync(holdCold,{force:true});
      };
      child.on("message",onBoot);
      const reader=createInterface({input:child.stdout});
      return await new Promise((resolve,reject)=>{
        function done(err,result){clearTimeout(timer);child.off("message",onBoot);if(child.connected)child.disconnect();reader.close();child.stdout.resume();child.off("close",exit);if(err)reject(err);
          else if(expected&&(stages[0]!=="guard-starting"||!stages.includes(expected)))reject(Error("Unverified pre-ready boot stages: "+stages));
          else resolve(result);}
        const exit=()=>done(Error("fixture launcher exited before readiness")),timer=setTimeout(()=>done(Error("fixture launcher readiness timed out")),145_000);
        child.once("close",exit);
        reader.on("line",line=>{try{const raw=JSON.parse(line);if(raw.miboReady)done(undefined,raw);}catch{}});
      });
    }
    let legacyEntry;
    const hungGuard=process.argv.includes("--hung-guard");
    if(hungGuard&&!official)fs.writeFileSync(holdGuard,initialGuard);
    if(official||legacySplit){
      const sha=require("node:crypto").createHash("sha256").update(fs.readFileSync(official??legacySplit)).digest("hex");
      if(official)assert.equal(sha,"62a13683a1966c077385084b0c2ac3efee03a0e6afdbcaf624150602b002a9ba","fixture must use exact officially shipped MiBo");
      const dir=path.join(temp,"official");fs.mkdirSync(dir);legacyEntry=path.join(dir,"mibo-host.cjs");
      fs.writeFileSync(legacyEntry,cp.execFileSync("tar",["-xOf",official??legacySplit,"mibo-host.cjs"],{maxBuffer:32*1024*1024}));
      fs.symlinkSync(path.join(root,"node_modules"),path.join(dir,"node_modules"),"junction");
    }
    const {url:advertisedUrl,instanceId,...owner}=legacyEntry?await start(0,null,legacyEntry):await start();
    const url=directTls?advertisedUrl.replace("0.0.0.0","127.0.0.1"):advertisedUrl;
    if(directTls)assert.match(advertisedUrl,/^https:\/\/0\.0\.0\.0:/);
    const realFetch=async(address,{body,headers,method,signal})=>{
      if(!directTls)return fetch(address,{body,headers,method,signal});
      return new Promise((resolve,reject)=>{
        const req=require("node:https").request(address,{headers,method,signal,ca:certificate},res=>{
          const chunks=[];res.on("data",chunk=>chunks.push(chunk));res.on("error",reject);
          res.on("end",()=>resolve({status:res.statusCode,json:async()=>JSON.parse(Buffer.concat(chunks).toString())}));
        });
        req.on("error",reject);req.end(body);
      });
    };
    const auth=(pair,proof=pair)=>({authorization:"Bearer "+pair.credential,"x-easymint-update-device":proof.deviceCredential,"x-easymint-update-instance":instanceId});
    async function call(route,body,headers={}){
      const res=await realFetch(url+route,{method:body===undefined?"GET":"POST",headers:{...headers,connection:"close"},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(route==="/host-recovery/restart"?80_000:route==="/host-update/restart-guard"?16_000:4000)}).catch(e=>{throw new Error(route+": "+e.message,{cause:e});});
      const raw=await res.json();return {...raw,status:res.status};
    }
    const invite=()=>cp.execFileSync(process.execPath,[legacyEntry??base,"invite","--root",data],{encoding:"utf8",env}).trim();
    const paired=(label)=>call("/pair",{label,invite:invite()},{"x-easymint-platform":"darwin"}).then(r=>{assert.equal(r.status,200);return r.result;});
    const second=await paired("Fixture independent desktop");
    const hostInfo=async()=>{const r=await call("/status",undefined,auth(second));assert.equal(r.status,200);return r.result;};
    const discovery=async(asset)=>call("/host-update/status",{instanceId,components:true,progress:true,bundle:asset?.manifest},auth(second)).then(r=>{assert.equal(r.status,200);return r.result;});
    async function upload(asset){
      const h={...auth(second),"content-type":"application/octet-stream","x-easymint-mibo-bundle":Buffer.from(JSON.stringify(asset.manifest)).toString("base64url"),connection:"close","content-length":String(asset.bytes.length)};
      const res=await realFetch(url+"/host-update/bundle",{method:"PUT",headers:h,body:asset.bytes,signal:AbortSignal.timeout(10_000)});
      const raw=await res.json();assert.equal(res.status,200,JSON.stringify(raw));assert.equal(raw.result.phase,"preparing");
    }
    async function until(check,description,timeout=110_000){
      const deadline=Date.now()+timeout;
      for(;;){const result=await check().catch(()=>undefined);if(result)return result;if(Date.now()>deadline)throw Error("No verified "+description);await delay(100);}
    }
    if(legacySplit){
      const before=await hostInfo();
      assert.equal(before.hostUpdateTopology,1);
      assert.equal(before.hostRecoveryProtocol,undefined);
      assert.notEqual((await call("/host-recovery/status",{instanceId},auth(second))).status,200);
      assert.equal((await call("/chat",{method:"save-profile",args:[{name:"Existing split launcher"}]},auth(second))).status,200);
      const originalPort=Number(new URL(url).port);
      running.child.kill("SIGTERM");await running.closed;
      assert.equal((await start(originalPort)).instanceId,instanceId);
      assert.equal((await hostInfo()).hostRecoveryProtocol,1);
      assert.equal((await call("/chat",{method:"profile",args:[]},auth(second))).result.name,"Existing split launcher");
      console.log("PASS: real prior split launcher replaced, same instance, port and pairing retained");
    }
    if(recoveryOnly){
      const phone=await call("/pair",{label:"Fixture phone",invite:cp.execFileSync(process.execPath,[base,"invite","--root",data],{encoding:"utf8",env}).trim()});
      assert.equal(phone.status,200);
      assert.equal(phone.result.deviceCredential,undefined);
      const phoneAuth={authorization:"Bearer "+phone.result.credential};
      const recovery=()=>call("/host-recovery/status",{instanceId},phoneAuth);
      const restart=headers=>call("/host-recovery/restart",{instanceId},headers);
      const activeProcesses=()=>{
        const rows=fs.readFileSync(trace,"utf8").trim().split("\n").map(JSON.parse);
        return rows.filter(row=>{try{process.kill(row.pid,0);return true;}catch{return false;}});
      };
      const getWorker=()=>activeProcesses().find(row=>row.worker)?.pid;
      const oldWorker=getWorker();
      assert.ok(oldWorker);
      const guardPid=activeProcesses().find(row=>row.role==="mibo-update-guard").pid;
      process.kill(oldWorker,"SIGKILL");
      await until(async()=>{const r=await recovery();return r.result?.workerState==="stopped"&&r.result.canRestart;},"stopped worker");
      await delay(1200);
      assert.equal(getWorker(),undefined,"guard must not start an unrequested worker");
      assert.equal((await restart({authorization:"Bearer "+second.deviceCredential})).status,403);
      assert.equal((await restart({...phoneAuth,origin:"https://other.invalid"})).status,403);
      assert.notEqual((await call("/host-recovery/restart",{instanceId:require("node:crypto").randomUUID()},phoneAuth)).status,200);
      fs.writeFileSync(rejectWorker,"1");
      assert.notEqual((await restart(phoneAuth)).status,200);
      await until(async()=>{const r=await recovery();return r.result?.workerState==="failed"&&r.result.canRestart;},"failed explicit startup");
      fs.rmSync(rejectWorker);
      fs.writeFileSync(holdCold,"1");
      const requested=restart(phoneAuth);
      await until(async()=>{const r=await recovery();return r.result?.workerState==="starting"&&!r.result.canRestart;},"one requested startup");
      assert.equal((await restart(auth(second))).status,409);
      assert.equal((await call("/host-update/status",{instanceId,bundle:{schema:2,version:"0.3.0",sha256:"a".repeat(64),size:99}},auth(second))).status,409);
      fs.rmSync(holdCold);
      assert.equal((await requested).result,true);
      const status=await hostInfo();
      assert.equal(status.instanceId,instanceId);
      assert.equal(status.hostRuntime.version,"mibo/"+from);
      assert.equal(activeProcesses().filter(row=>row.worker).length,1);
      assert.equal(activeProcesses().find(row=>row.role==="mibo-update-guard").pid,guardPid);
      const phoneStatus=await call("/status",undefined,phoneAuth);
      assert.equal(phoneStatus.result.instanceId,instanceId);
      assert.equal((await restart(auth(second))).status,409);
      console.log("PASS: stopped vs failed, no automatic restart, existing phone/desktop authority, target validation, concurrent requests and updates, original instance and installed version reconnected");
      return;
    }
    if(official){
      const before=await hostInfo();assert.equal(before.hostRuntime.version,"mibo/0.2.1");
      assert.equal(before.hostUpdateEvents,undefined);assert.equal(before.hostUpdateTopology,undefined);
      assert.notEqual((await call("/host-update/status",{instanceId},auth(second))).status,200);
      assert.equal((await call("/chat",{method:"save-profile",args:[{name:"Official old host"}]},auth(second))).status,200);
      // Simulate the authorized installer's process replacement on this
      // disposable instance. The published no-guard server cannot report this hop.
      running.child.kill("SIGTERM");await running.closed;
      assert.equal((await start(Number(new URL(url).port))).instanceId,instanceId);
      const migrated=await hostInfo();assert.equal(migrated.hostUpdateTopology,1);
      assert.equal((await call("/chat",{method:"profile",args:[]},auth(second))).result.name,"Official old host");
      console.log("PASS: exact public 0.2.1 bundle has no guard; first local migration of same address, pairing and data verified");
    }
    if(hungGuard&&!official){
      const phase=await hostInfo();
      assert.equal(phase.hostUpdateTopology,1);assert.equal(phase.hostGuardVersion,undefined);
      assert.equal((await call("/health")).status,200);
      assert.equal((await call("/chat",{method:"profile",args:[]},auth(second))).status,200);
      assert.equal(phase.hostGuardRestartAvailable,undefined,"a slow but living guard isn't a stopped process");
      fs.rmSync(holdGuard);
      await until(async()=>{const m=await hostInfo();return m.hostGuardVersion===initialGuard?m:undefined;},"late guard readiness");
    }
    const info=await hostInfo();
    assert.deepEqual(info.hostUpdateEvents,{protocol:1});
    assert.equal(info.hostUpdateComponents,1);assert.equal(info.hostGuardVersion,initialGuard);
    const wsUrl=url.replace(/^http(s?):/,"ws$1:")+"/host-update/events";
    const peer=(headers)=>{
      const ws=new WebSocket(wsUrl,{headers,ca:certificate,handshakeTimeout:3000});sockets.add(ws);
      const frames=[];ws.on("message",buf=>frames.push(JSON.parse(buf.toString())));ws.on("error",()=>{});
      return {ws,frames};
    };
    for(const headers of [auth(second,owner),{...auth(second),"x-easymint-update-instance":"00000000-0000-4000-8000-111111111111"},{authorization:"Bearer "+second.credential}]){
      const {ws}=peer(headers);assert.equal(await new Promise(resolve=>ws.once("unexpected-response",(_req,response)=>{response.resume();resolve(response.statusCode);})),403);ws.terminate();
    }
    const observer=peer(auth(owner)),watch=(p,match,label)=>until(async()=>p.frames.find(match),label);
    const first=await watch(observer,f=>f.workerReady&&f.guardVersion===initialGuard,"first authenticated frame");
    assert.equal(first.state.instanceId,instanceId);
    const revoked=await paired("Fixture revoked desktop"),revokedSocket=peer(auth(revoked));
    await watch(revokedSocket,f=>f.workerReady,"valid subscription before revocation");
    const revocation=new Promise(resolve=>revokedSocket.ws.once("close",resolve));
    assert.equal((await call("/revoke",{deviceId:revoked.deviceId},auth(owner))).status,200);
    assert.equal(await revocation,1008);
    assert.equal((await call("/chat",{method:"save-profile",args:[{name:"Guard fixture"}]},auth(second))).status,200);
    const processes=()=>fs.readFileSync(trace,"utf8").trim().split("\n").map(JSON.parse);
    let originalGuard=processes().find(p=>p.role==="mibo-update-guard").pid;
    const originalWorker=processes().find(p=>p.worker).pid;
    function sample(){
      if(!process.argv.includes("--idle-sample"))return;
      const pids=[running.child.pid,originalGuard,originalWorker].join(",");
      console.log("IDLE (pid, cpu time, RSS KiB)\n"+cp.execFileSync("ps",["-p",pids,"-o","pid=,time=,rss="],{encoding:"utf8"}).trim());
    }
    if(process.argv.includes("--idle-sample")){sample();await delay(20_000);sample();}
    // Kill only the reporting/updating child, not its sibling worker or launcher.
    const chatSocket=new WebSocket(url.replace(/^http/u,"ws")+"/events",{headers:auth(second),ca:certificate});
    sockets.add(chatSocket);await new Promise((resolve,reject)=>{chatSocket.once("open",resolve);chatSocket.once("error",reject);});
    const closed=new Promise(resolve=>observer.ws.once("close",resolve));
    process.kill(originalGuard,"SIGKILL");await closed;
    const down=await until(async()=>{const m=await hostInfo();return m.hostGuardRestartAvailable===1?m:undefined;},"positive inactive guard witness");
    assert.equal(down.instanceId,instanceId);
    assert.equal(chatSocket.readyState,WebSocket.OPEN);
    assert.equal((await call("/chat",{method:"profile",args:[]},auth(second))).result.name,"Guard fixture");
    assert.equal(processes().filter(p=>p.worker).length,1);
    assert.equal((await call("/host-update/restart-guard",{instanceId},{authorization:auth(second).authorization})).status,403);
    assert.equal((await call("/host-update/restart-guard",{instanceId},auth(second))).result,true);
    assert.equal((await hostInfo()).hostGuardRestartAvailable,undefined);
    assert.equal(chatSocket.readyState,WebSocket.OPEN);
    assert.equal(processes().filter(p=>p.worker).length,1);
    originalGuard=processes().findLast(p=>p.role==="mibo-update-guard").pid;
    assert.equal(processes().filter(p=>p.worker)[0].pid,originalWorker);
    const upgradedObserver=peer(auth(owner)),beforeUpgrade=await watch(upgradedObserver,f=>f.workerReady,"restarted independent guard");
    fs.writeFileSync(hold,"1");await upload(worker);
    await watch(upgradedObserver,f=>f.epoch===beforeUpgrade.epoch&&!f.workerReady&&f.state.step==="restarting","stream while worker is down");
    await until(async()=>{try{const r=await call("/health");return r.status===503;}catch{return true;}},"business listener stopped while guard remains",20_000);
    const during=peer(auth(second));await watch(during,f=>!f.workerReady&&f.state.step==="restarting","new status subscription while worker is down");
    const reread=await call("/host-update/status",{instanceId,progress:true,components:true},auth(second));
    assert.equal(reread.status,200);assert.equal(reread.result.step,"restarting");
    const blockedOffer=await call("/host-update/status",{instanceId,bundle:worker.manifest},auth(second));
    assert.equal(blockedOffer.status,409);
    if(process.argv.includes("--interrupt-updater")){
      const replacementCount=processes().filter(p=>p.worker).length;
      const stop=new Promise(resolve=>upgradedObserver.ws.once("close",resolve));
      process.kill(originalGuard,"SIGKILL");await stop;fs.rmSync(hold);
      const folder=path.join(data,".mibo-host-updates");
      const failed=await until(async()=>{const s=JSON.parse(fs.readFileSync(path.join(folder,"state.json"),"utf8"));return s.phase==="failed"?s:undefined;},"durable interruption receipt");
      assert.equal(failed.active,undefined);assert.match(failed.error,/未确认/);
      await delay(350);
      assert.equal((await call("/health")).status,503);
      assert.equal(processes().filter(p=>p.worker).length,replacementCount,"do not launch a last-version fallback");
      console.log("PASS: killing updater during an explicit activation leaves no uncommitted worker and launches no fallback");
      return;
    }
    fs.rmSync(hold);
    await watch(upgradedObserver,f=>f.state.phase==="succeeded"&&f.state.current===workerOnlyVersion&&f.epoch===beforeUpgrade.epoch,"worker-only commit");
    assert.equal(processes().filter(p=>p.worker).length,3,"initial worker, early exit, automatic retry");
    assert.equal((await call("/chat",{method:"profile",args:[]},auth(second))).result.name,"Guard fixture");
    assert.deepEqual(processes().filter(p=>p.role==="mibo-update-guard").map(p=>p.pid).slice(-1),[originalGuard]);
    assert.equal((await hostInfo()).hostGuardVersion,initialGuard);
    const offered=await discovery(guard);assert.equal(offered.available,release.version);assert.equal(offered.availableGuard,nextGuard);
    assert.equal(offered.current,workerOnlyVersion);
    await upload(guard);
    await until(async()=>{const r=await discovery();const info=await hostInfo();return r.phase==="succeeded"&&r.targetGuard===nextGuard&&r.guardVersion===nextGuard&&info.hostGuardVersion===nextGuard;},"guard-only commit through live worker and guard");
    const active=peer(auth(owner));assert.notEqual((await watch(active,f=>f.guardVersion===nextGuard,"replacement guard frame")).epoch,first.epoch);
    assert.equal((await call("/chat",{method:"profile",args:[]},auth(second))).result.name,"Guard fixture");
    if(hardCut)fs.writeFileSync(holdGuard,badGuard);
    else if(pointerError)fs.writeFileSync(pointer,"1");
    else fs.writeFileSync(reject,badGuard);
    await upload(bad);
    if(hardCut){
      const ledger=path.join(data,".mibo-host-updates","guard-state.json");
      await until(async()=>JSON.parse(fs.readFileSync(ledger,"utf8")).pending?.guardVersion===badGuard&&
        processes().some(p=>p.role==="mibo-update-guard"&&p.version===badGuard),"durable guard trial before power cut");
      const prior=running;process.kill(-prior.child.pid,"SIGKILL");await prior.closed;fs.rmSync(holdGuard);
      assert.equal((await start(Number(new URL(url).port),"worker-starting")).instanceId,instanceId);
    }
    const folder=path.join(data,".mibo-host-updates"),read=name=>JSON.parse(fs.readFileSync(path.join(folder,name),"utf8"));
    const failed=await until(async()=>{const r=read("progress.json").last;return r.targetGuard===badGuard&&r.outcome==="failed"?r:undefined;},"failed guard receipt");
    assert.equal(failed.rollback,undefined);assert.deepEqual(read("progress.json").events,[]);
    assert.equal(read("guard-state.json").active.version,release.version);
    if(pointerError)assert.equal(fs.existsSync(pointer),false);
    if(!hardCut){
      const count=processes().length;
      await new Promise(resolve=>setTimeout(resolve,350));
      assert.equal(processes().length,count,"a failed explicit guard update must not start an old guard or worker");
      assert.equal((await hostInfo()).instanceId,instanceId);
      assert.equal((await call("/chat",{method:"profile",args:[]},auth(second))).result.name,"Guard fixture");
    }
    console.log("PASS: real guarded progress, prior program retained, failed trial reported without automatic restart/rollback; original pair and data survive explicit restart");
  }catch(error){console.error(error.stack||error,logs);throw error;}
  finally{
    fs.rmSync(holdCold,{force:true});fs.rmSync(hold,{force:true});
    fs.rmSync(holdGuard,{force:true});
    for(const ws of sockets)if(ws.readyState!==WebSocket.CLOSED)ws.terminate();
    if(running){if(running.child.exitCode===null&&running.child.signalCode===null)running.child.kill("SIGTERM");await running.closed;}
    fs.rmSync(temp,{recursive:true,force:true,maxRetries:3});
  }
}
// An unresolved shutdown promise must not count as a passing integration test.
const incomplete=()=>{console.error("FAIL: fixture event loop ended before completion");process.exitCode=1;};
process.once("beforeExit",incomplete);
main().catch(()=>{process.exitCode=1;}).finally(()=>process.off("beforeExit",incomplete));
