// End-to-end release rehearsal: real CLI entry, SQLite pairing, two distinct desktops,
// stable supervisor, candidate archive/npm/check-runtime and reconnect to the same host.
// All data is disposable, both desktop pairs send the real local bundle, and
// any external fetch by the host fails this rehearsal. No published asset is needed.
const assert=require("node:assert/strict");
const fs=require("node:fs"),p=require("node:path"),os=require("node:os"),child=require("node:child_process");
const {createHash}=require("node:crypto"),{createInterface}=require("node:readline"),http=require("node:http");
const {setTimeout:delay}=require("node:timers/promises");
const {miboHostOptions}=require("./build.cjs"),{packageMiBo}=require("./package-mibo.cjs");
const root=p.resolve(__dirname,".."),stable=require("../resources/mibo/release.json").version;
async function main(){
  const manual=process.argv.includes("--manual");
  const tlsProxy=process.argv.includes("--tls-proxy");
  if(manual&&(process.platform!=="darwin"||process.argv.includes("--embedded")||process.argv.includes("--crash")||process.argv.includes("--crash-pending")||tlsProxy))
    throw Error("--manual requires macOS and the standalone non-crash fixture.");
  const temp=fs.mkdtempSync(p.join(os.tmpdir(),"em-mibo-release-proof-"));
  let host; const seen=[];const logs=[];
  const operator=manual?require("./mibo-supervised-upgrade-manual.cjs").controls():undefined;
  const crash=process.argv.includes("--crash")&&process.platform!=="win32";
  const crashPending=process.argv.includes("--crash-pending")&&process.platform!=="win32";
  const embedded=process.argv.includes("--embedded"), runtime=process.env.MIBO_TEST_RUNTIME||process.execPath;
  try{
    const fixture=p.join(temp,"local-fixture.cjs");
    const stableBuild=p.join(temp,"candidate","mibo-host.cjs");
    const bootstrap=p.join(temp,"bootstrap","mibo-host.cjs"),from=stable+"-dev.9999";
    for(const [outfile,version] of [[bootstrap,from],[stableBuild,stable]]){
      fs.mkdirSync(p.dirname(outfile));
      const opts=miboHostOptions({outfile});opts.define.__MIBO_BUILD_VERSION__=JSON.stringify(version);
      await require("esbuild").build(opts);
    }
    // The bootstrap represents an existing installation; candidate gets its OWN dependencies via install-runtime.
    fs.symlinkSync(p.join(root,"node_modules"),p.join(p.dirname(bootstrap),"node_modules"),"junction");
    const archive=await packageMiBo(stableBuild,stable),a=fs.readFileSync(archive);
    const bundle={...JSON.parse(fs.readFileSync(p.join(p.dirname(archive),"mibo-release.json"),"utf8")),size:a.length};
    assert.equal(bundle.sha256,createHash("sha256").update(a).digest("hex"));
    const holdCandidate=p.join(temp,"hold-candidate"),holdRecovery=p.join(temp,"hold-recovery");
    const marker=p.join(temp,"install.count"),rejectCandidate=p.join(temp,"reject-candidate-once"),commitFailure=p.join(temp,"fail-next-pointer-write"),
      networkAccess=p.join(temp,"unexpected-network-request"),unpackHold=p.join(temp,"hold-unpack");
    fs.writeFileSync(fixture,`const fs=require("node:fs"),path=require("node:path"),fallback=globalThis.fetch;
const zlib=require("node:zlib"),gunzip=zlib.gunzip;
zlib.gunzip=(...args)=>{
  if(fs.existsSync(${JSON.stringify(unpackHold)})){
    const wait=setInterval(()=>{if(!fs.existsSync(${JSON.stringify(unpackHold)})){clearInterval(wait);gunzip(...args);}},30);
    return;
  }
  return gunzip(...args);
};
if(path.basename(process.argv[1]||"")==="install-runtime.cjs")fs.appendFileSync(${JSON.stringify(marker)},"1");
if(process.env.EASYMINT_MIBO_SUPERVISED==="1" && process.argv[2]==="serve"){
  const marker=process.argv.includes(${JSON.stringify(stable)})?${JSON.stringify(holdCandidate)}:${JSON.stringify(holdRecovery)};
  const until=Date.now()+45_000;
  while(fs.existsSync(marker)&&Date.now()<until)Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,100);
  if(process.argv.includes(${JSON.stringify(stable)}) && fs.existsSync(${JSON.stringify(rejectCandidate)}))process.exit(42);
}
const realRename=fs.renameSync;
fs.renameSync=function(from,to){
  if(fs.existsSync(${JSON.stringify(commitFailure)}) && String(to).split(path.sep).join("/").endsWith("/.mibo-host-updates/state.json") && JSON.parse(fs.readFileSync(from,"utf8")).phase==="succeeded"){
    fs.unlinkSync(${JSON.stringify(commitFailure)});throw Object.assign(Error("simulated disk EIO"),{code:"EIO"});
  }
  return realRename.apply(this,arguments);
};
globalThis.fetch=async (...args)=>{
  if(String(args[0]).startsWith("http://127.0.0.1:"))return fallback(...args);
  fs.writeFileSync(${JSON.stringify(networkAccess)},"1");
  throw Error("fixture forbids any external fetch");
};`);
    const data=p.join(temp,"instance"),env={PATH:process.env.MIBO_TEST_HOST_PATH??process.env.PATH,HOME:temp,USERPROFILE:temp,TMPDIR:os.tmpdir(),SystemRoot:process.env.SystemRoot,
      ...(process.env.MIBO_TEST_RUNTIME?{ELECTRON_RUN_AS_NODE:"1"}:{}), NODE_OPTIONS:"--require "+JSON.stringify(fixture), npm_config_cache:process.env.npm_config_cache||p.join(os.homedir(),".npm"),
      npm_config_fetch_retries:"0",npm_config_offline:process.env.MIBO_TEST_ONLINE_DEPS==="1"?"false":"true",npm_config_audit:"false"};
    let guardProxyPort;
    if(tlsProxy){
      const temporary=http.createServer();
      await new Promise((resolve,reject)=>{temporary.once("error",reject);temporary.listen(0,"127.0.0.1",resolve);});
      guardProxyPort=temporary.address().port;
      await new Promise(resolve=>temporary.close(resolve));
      env.EASYMINT_MIBO_UPDATE_STATUS_PROXY="1";
      env.EASYMINT_MIBO_UPDATE_STATUS_PORT=String(guardProxyPort);
    }
    async function start(port=0){
      operator?.signal.throwIfAborted();
      host=child.spawn(runtime,[bootstrap,"serve","--root",data,"--port",String(port),"--resources",p.join(root,"resources"),"--version",from,...(embedded?["--bootstrap","true"]:[])],
        {stdio:["pipe","pipe","pipe"],env,windowsHide:true,detached:crash||crashPending||manual});
      const proc=host;
      const closed=new Promise(r=>proc.once("close",r));
      proc.stderr.on("data",c=>{if(!manual){logs.push(String(c).slice(-2000));if(process.env.MIBO_TEST_VERBOSE==="1")process.stderr.write(c);}});
      const ready=new Promise((res,rej)=>{
        const abort=()=>settle(Error("手测在启动完成前结束。"));
        const rl=createInterface({input:proc.stdout});const timer=setTimeout(()=>settle(Error("no ready")),50000);
        const closedEarly=()=>settle(Error("MiBo exited before ready. "+logs.slice(-1)));
        function settle(err,address){
          clearTimeout(timer);operator?.signal.removeEventListener("abort",abort);proc.off("close",closedEarly);
          rl.close();proc.stdout.resume(); // drain routine worker output without printing credentials
          if(err)rej(err);else res(address);
        }
        rl.on("line",line=>{try{const r=JSON.parse(line);if(r.miboReady)settle(undefined,r);}catch{}});
        proc.once("close",closedEarly);
        operator?.signal.addEventListener("abort",abort,{once:true});
        if(operator?.signal.aborted)abort();
      });
      return {address:await ready,closed};
    }
    let one=await start();const {url,instanceId}=one.address;
    async function rpc(route,body,who,asDevice,extra){
      const h={...extra};if(who)h.authorization="Bearer "+who.credential;
      if(asDevice)h["x-easymint-update-device"]=asDevice.deviceCredential;
      const res=await fetch(url+route,{headers:h,method:body!==undefined?"POST":"GET",body:body!==undefined?JSON.stringify(body):undefined});
      const v=await res.json();return {...v,status:res.status};
    }
    function invite(){
      return child.execFileSync(process.execPath,[bootstrap,"invite","--root",data],{encoding:"utf8",env}).trim();
    }
    if(operator){
      await operator.run({temp,data,from,stable,url,instanceId,invite,hostClosed:one.closed});
      return;
    }
    async function pair(platform,label){
      const {result,status}=await rpc("/pair",{invite:invite(),label},null,null,platform?{"x-easymint-platform":platform}:{});assert.equal(status,200);return result;
    }
    const b=await pair("win32","second independent PC"),a1=await pair("darwin","first PC"),phone=await pair(null,"phone");
    assert.notEqual(b.deviceId,a1.deviceId);assert.equal(phone.deviceCredential,undefined);
    const service=(await rpc("/status",undefined,b)).result;
    assert.equal(service.hostUpdateProtocol,2);assert.equal(service.hostUpdateProgress,1);
    if(tlsProxy){
      await require("./mibo-supervised-upgrade-proxy.cjs")({temp,upstream:url,archive,bundle,instanceId,from,b,a1,phone,guardProxyPort,
        holdWorker:()=>fs.writeFileSync(holdCandidate,"1"), releaseWorker:()=>fs.rmSync(holdCandidate,{force:true}),
        async restartTrusted(){
          host.kill("SIGTERM");await one.closed;
          env.EASYMINT_MIBO_MOBILE_TRUST_TLS_PROXY="1";
          one=await start(Number(new URL(url).port));
          assert.equal(one.address.instanceId,instanceId);
        },
      });
      assert.equal(fs.existsSync(networkAccess),false);
      console.log("PASS: real trusted HTTPS reverse proxy, desktop PUT and independent same-origin WSS remain observable during worker shutdown; verified same instance and second desktop, trust/certificate/credential negatives passed.");
      return;
    }
    const payload={instanceId,bundle,progress:true},profileName="Fixture host: unchanged";
    assert.equal((await rpc("/chat",{method:"save-profile",args:[{name:profileName}]},a1)).status,200);
    const verifyData=async()=>{assert.equal((await rpc("/chat",{method:"profile",args:[]},b)).result.name,profileName);};
    await verifyData();
    const metadata=(who=b)=>rpc("/host-update/status",payload,who,who);
    async function upload(who,asDevice=who,bytes=a,offer=bundle,extra){
      const h={"content-type":"application/octet-stream","x-easymint-update-instance":instanceId,
        "x-easymint-mibo-bundle":Buffer.from(JSON.stringify(offer)).toString("base64url"),...extra};
      if(who)h.authorization="Bearer "+who.credential;
      if(asDevice?.deviceCredential)h["x-easymint-update-device"]=asDevice.deviceCredential;
      const r=await fetch(url+"/host-update/bundle",{method:"PUT",headers:h,body:bytes});
      return {...await r.json(),status:r.status};
    }
    const waitFor=async(phase,who=b,step,expectedId)=>{
      const until=Date.now()+(step?20_000:14*60_000);
      for(;;){
        await delay(200);
        if(host.exitCode!==null||host.signalCode!==null)throw Error("Supervised process exited before "+phase+": "+host.exitCode);
        let s;try{s=(await metadata(who)).result;}catch{}
        if(s && !seen.includes(s.phase))seen.push(s.phase);
        if(s?.phase===phase && (!step || step===s.step) && (!expectedId || expectedId===s.updateId))return s;
        if(s?.phase==="failed"&&phase!=="failed"&&!step)throw Error("Update failed: "+s.error);
        if(Date.now()>until)throw Error("No verified final version");
      }
    };
    assert.equal((await rpc("/host-update/status",{instanceId},b,b)).result.available,undefined);
    const current=(await metadata()).result;
    assert.equal(current.current,from);assert.equal(current.available,stable);assert.equal(current.source,"bundle");
    for(const [who,proof,extra] of [[b,a1],[phone,null],[b,null],[null,b],[{credential:b.deviceCredential},b],[b,b,{origin:"https://example.invalid"}]]) {
      assert.ok((await upload(who,proof,a,bundle,extra)).status>=400);
    }
    const revoked=await pair("linux","revoked PC");assert.equal((await rpc("/revoke",{deviceId:revoked.deviceId},b)).status,200);
    assert.ok((await upload(revoked)).status>=400);
    assert.ok((await upload(b,b,a,bundle,{"x-easymint-update-instance":require("node:crypto").randomUUID()})).status>=400);
    assert.ok((await upload(b,b,a,{...bundle,url:"file:///irrelevant"})).status>=400);
    assert.ok((await rpc("/host-update/apply",{instanceId,version:stable},b,b)).status>=400);
    // Leave the first authentic desktop's body half-sent while a second paired
    // desktop observes the stage, real byte count and server-owned device name.
    const partial=http.request(url+"/host-update/bundle",{method:"PUT",headers:{
      authorization:"Bearer "+a1.credential,"x-easymint-update-device":a1.deviceCredential,"x-easymint-update-instance":instanceId,
      "x-easymint-mibo-bundle":Buffer.from(JSON.stringify(bundle)).toString("base64url"),
      "content-type":"application/octet-stream","content-length":bundle.size,
    }});
    partial.on("error",()=>{});
    const firstBytes=16_384;partial.write(a.subarray(0,firstBytes));
    const receiving=await waitFor("preparing",b,"receiving");
    assert.deepEqual(receiving.triggeredBy,{deviceId:a1.deviceId,label:"first PC"});
    assert.ok(receiving.transfer.receivedBytes>0&&receiving.transfer.receivedBytes<=firstBytes);
    assert.equal(receiving.transfer.totalBytes,a.length);
    const oldView=(await rpc("/host-update/status",{instanceId,bundle},b,b)).result;
    assert.equal(oldView.phase,"preparing");assert.equal(oldView.step,undefined);assert.equal(oldView.triggeredBy,undefined);
    partial.destroy();
    const aborted=await waitFor("failed",b,"receiving",receiving.updateId);
    assert.equal(aborted.failedStep,"receiving");assert.equal(aborted.rollback,undefined);assert.match(aborted.error,/中断/);
    assert.deepEqual(aborted.triggeredBy,receiving.triggeredBy);
    await verifyData();
    // Break the bytes without changing the app's checked-in-format release metadata.
    const damaged=Buffer.from(a);damaged[0]^=1;
    const bad=(await upload(a1,a1,damaged));assert.equal(bad.status,400);assert.match(bad.error,/SHA-256/);
    const corrupt=(await metadata()).result;
    assert.equal(corrupt.phase,"failed");assert.equal(corrupt.failedStep,"receiving");assert.notEqual(corrupt.updateId,receiving.updateId);
    await verifyData();
    assert.equal(fs.existsSync(marker),false);
    if(crashPending){
      const ledger=p.join(data,".mibo-host-updates","state.json"),audit=p.join(data,".mibo-host-updates","progress.json");
      const read=file=>JSON.parse(fs.readFileSync(file,"utf8"));
      async function until(condition,timeout=65000){
        const deadline=Date.now()+timeout;
        for(;;){
          if(await condition())return;
          if(Date.now()>deadline)throw Error("No crash/recovery proof");
          await delay(75);
        }
      }
      fs.writeFileSync(holdCandidate,"1");
      const ack=await upload(b);
      assert.equal(ack.result?.phase,"preparing",JSON.stringify(ack));
      await until(async()=>{
        if(read(ledger).phase!=="restarting")return false;
        try{return !(await fetch(url+"/health",{signal:AbortSignal.timeout(350)})).ok;}catch{return true;}
      });
      const pending=read(audit).last;
      assert.equal(pending.step,"restarting");assert.equal(pending.rollback,undefined);
      // Kill the disposable supervisor/worker after the old listener actually
      // went down and before the candidate was allowed to return READY.
      process.kill(-host.pid,"SIGKILL");await one.closed;
      fs.unlinkSync(holdCandidate);fs.writeFileSync(holdRecovery,"1");
      const starting=start(Number(new URL(url).port));
      await until(()=>read(audit).last.outcome==="failed");
      assert.equal(read(audit).last.outcome,"failed");
      assert.equal((await fetch(url+"/health",{signal:AbortSignal.timeout(350)}).catch(()=>undefined))?.ok??false,false);
      fs.unlinkSync(holdRecovery);
      one=await starting;
      assert.equal(one.address.instanceId,instanceId);
      const back=await waitFor("failed",a1,"restarting",pending.updateId);
      assert.equal(back.current,from);assert.equal(back.rollback,undefined);await verifyData();
    }
    // This real candidate passes check-runtime but exits on serve. Only an explicit
    // fixture/operator restart may start the previously committed program.
    const verifyFailureAndRestart=async()=>{
      const deadline=Date.now()+160_000,folder=p.join(data,".mibo-host-updates");
      for(;;){
        try{const receipt=JSON.parse(fs.readFileSync(p.join(folder,"progress.json"),"utf8")).last;
          if(receipt?.outcome==="failed" && receipt.failedStep==="restarting"){
            assert.equal(receipt.rollback,undefined);break;
          }
        }catch(error){if(error.code!=="ENOENT")throw error;}
        if(Date.now()>deadline)throw Error("No failed activation receipt");await delay(60);
      }
      assert.equal(JSON.parse(fs.readFileSync(p.join(folder,"state.json"),"utf8")).active,undefined);
      assert.equal((await fetch(url+"/health",{signal:AbortSignal.timeout(350)}).catch(()=>undefined))?.ok??false,false);
      host.kill("SIGTERM");await one.closed;one=await start(Number(new URL(url).port));
      assert.equal(one.address.instanceId,instanceId);await verifyData();
    };
    const beforeUnpack=fs.existsSync(marker)?fs.readFileSync(marker,"utf8").length:0;
    fs.writeFileSync(rejectCandidate,"1");fs.writeFileSync(unpackHold,"1");
    {const ack=await upload(b);assert.equal(ack.result?.phase,"preparing",JSON.stringify(ack));}
    const unpacking=await waitFor("preparing",a1,"unpacking");
    assert.equal(unpacking.transfer.receivedBytes,a.length);assert.deepEqual(unpacking.triggeredBy,{deviceId:b.deviceId,label:"second independent PC"});
    assert.equal(fs.existsSync(marker)?fs.readFileSync(marker,"utf8").length:0,beforeUnpack);
    fs.unlinkSync(unpackHold);
    await verifyFailureAndRestart();
    fs.unlinkSync(rejectCandidate);
    fs.writeFileSync(commitFailure,"1"); // New worker reports ready but its durable pointer cannot commit.
    {const ack=await upload(b);assert.equal(ack.result?.phase,"preparing",JSON.stringify(ack));}
    await verifyFailureAndRestart();
    assert.equal(fs.existsSync(commitFailure),false);
    const before=fs.readFileSync(marker,"utf8").length;
    const replies=await Promise.all([upload(b),upload(a1)]);
    assert.ok(replies.some(r=>r.result?.phase==="preparing"),JSON.stringify(replies));
    for(const reply of replies)assert.ok(reply.status===409 || ["preparing","restarting"].includes(reply.result?.phase),JSON.stringify(reply));
    assert.equal((await waitFor("succeeded")).current,stable);await verifyData();
    assert.equal((await rpc("/status",undefined,b)).result.hostRuntime.version,"mibo/"+stable);
    assert.equal((await rpc("/status",undefined,a1)).result.instanceId,instanceId);
    assert.equal((await metadata(a1)).result.available,undefined);
    assert.equal(fs.readFileSync(marker,"utf8").length,before+1);
    // Only the test's own detached process group: genuine supervisor and worker SIGKILL,
    // then restart immediately with both orphaned heartbeat locks still present.
    if(crash)process.kill(-host.pid,"SIGKILL");else host.kill("SIGTERM");
    await one.closed;
    if(crash){
      assert.ok(fs.existsSync(p.join(data,".mibo-host-updates","supervisor.lock")));
      assert.ok(fs.existsSync(p.join(data,".mibo-runtime-owner.lock")));
    }
    const two=await start(Number(new URL(url).port));
    assert.equal(two.address.instanceId,instanceId);await verifyData();
    assert.equal((await rpc("/status",undefined,a1)).result.hostRuntime.version,"mibo/"+stable);
    assert.ok((await rpc("/host-update/status",{instanceId},revoked,revoked)).status>=400);
    host.kill("SIGTERM");await two.closed;
    assert.deepEqual(fs.readdirSync(p.join(data,".mibo-host-updates","uploads")),[]);
    assert.equal(fs.existsSync(networkAccess),false);
    const auditBytes=fs.readFileSync(p.join(data,".mibo-host-updates","progress.json"),"utf8");
    for(const forbidden of [a1.credential,a1.deviceCredential,b.credential,b.deviceCredential,phone.credential])assert.ok(!auditBytes.includes(forbidden));
    const audit=JSON.parse(auditBytes);
    assert.deepEqual(audit.events,[]);assert.equal(audit.last.outcome,"succeeded");
    assert.equal(audit.last.rollback,undefined);
    console.log("PASS: actual update receipt and bytes, failure without automatic rollback/restart, explicit restart retained original identity and user data; no external requests or history log");
  }catch(e){
    console.error(e instanceof Error?e.stack??e.message:String(e));if(logs.length)console.error(logs.slice(-3).join("").slice(-1200));throw e;
  }finally{
    try{
      for(const file of ["hold-candidate","hold-recovery","hold-unpack"])fs.rmSync(p.join(temp,file),{force:true});
      if(host && host.exitCode===null && host.signalCode===null){
        const proc=host,done=new Promise(r=>proc.once("close",r));
        proc.kill("SIGTERM");
        const limit=manual?setTimeout(()=>{
          // Only the detached process group that this disposable macOS run created.
          if(proc.pid && proc.exitCode===null && proc.signalCode===null)try{process.kill(-proc.pid,"SIGKILL");}catch{}
        },25_000):undefined;
        try{await done;}finally{clearTimeout(limit);}
      }
      fs.rmSync(temp,{recursive:true,force:true,maxRetries:3});
    }finally{operator?.dispose();}
  }
}
if(require.main===module)main().catch(()=>{process.exitCode=1;});
