import {randomUUID} from "node:crypto";
import {mkdirSync,mkdtempSync,rmSync} from "node:fs";
import path from "node:path";
import {expect,it,vi} from "vitest";
vi.mock("electron",()=>({app:{isPackaged:false,getPath:()=>path.join(process.cwd(),"temp","mock-user-data")}}));

it("executes a real paired sandbox shell without a project, returns exit/output, cancels on timeout and rejects project-only access",async()=>{
  const root=mkdtempSync(path.join(process.cwd(),"mibo-shell-fixture-"));
  vi.stubEnv("EASYMINT_HOME",path.join(root,"pc"));
  const [{MiBoLink,watchMiBoDevice},{miBoDevice},{Store},{ProjectService}]=await Promise.all([
    import("./mibo-link"),import("./mibo-device"),import("./store"),import("./project-service")]);
  const home=path.join(root,"host");mkdirSync(home);
  const host=new MiBoLink(home,undefined,()=>({}),async()=>{throw new Error("must not involve agent");},()=>{});
  const store=new Store(path.join(root,"pc")),projects=new ProjectService(store);
  const url="http://127.0.0.1:"+await host.listen("127.0.0.1",0);
  const pc={...host.pair("PC"),url},legacy={...host.pair("old"),url};
  const old=watchMiBoDevice(legacy,vi.fn());
  const worker=miBoDevice(pc,store,projects,{} as import("./agent-service").AgentService);
  const run=(command:string,timeoutMs=30000,signal?:AbortSignal)=>host.deviceCommand(pc.deviceId,{command,timeoutMs},signal);
  try {
    await expect.poll(()=>worker.online()&&old.online()).toBe(true);
    await expect(host.request(legacy.deviceId,"device-command",{command:"echo old"})).rejects.toThrow("更新");
    worker.change(true);
    await expect(run("echo denied")).rejects.toThrow("未获准");
    worker.change(false);worker.changeDevice(true);
    await expect(host.deviceCommand(pc.deviceId,{command:"echo denied",project:randomUUID()})).rejects.toThrow("项目");
    const command=process.platform==="win32"?"Write-Output 'hello'; exit 7":"printf hello; printf error >&2; exit 7";
    expect(await run(command)).toMatchObject({stdout:expect.stringContaining("hello"),code:7,truncated:false,timedOut:false});
    expect(await run(process.platform==="win32"?"Set-Content check.txt hello; Get-Content check.txt":"echo hello > check.txt && cat check.txt"))
      .toMatchObject({code:0,stdout:expect.stringContaining("hello")});
    const cwd=path.join(root,"user data");
    mkdirSync(cwd);
    const windows=process.platform==="win32";
    const write=windows?"Set-Content sample.txt custom":"echo custom > sample.txt";
    expect(await host.deviceCommand(pc.deviceId,{command:write,cwd})).toMatchObject({code:0,cwd});
    const file=path.join(cwd,"sample.txt");
    expect(await run(windows?`Get-Content -LiteralPath '${file}'`:`cat '${file}'`)).toMatchObject({code:0,stdout:expect.stringContaining("custom")});
    await expect(host.deviceCommand(pc.deviceId,{command:"echo no",cwd:path.join(root,"pc")})).rejects.toThrow("保护");
    const large=await run(windows?"Write-Output ('x' * 100000); Write-Output 'LOG_END'":"printf '%0100000d\\nLOG_END\\n' 0");
    const logRef=large.logs?.find(log=>log.stream==="stdout")?.ref;
    expect(logRef).toBeTruthy();
    expect(large.stdout).toBe("");
    expect(large.truncated).toBe(false);
    const log=(range:object)=>host.deviceCommand(pc.deviceId,{logRef,...range});
    expect((await log({query:"LOG_END"})).stdout).toBe("LOG_END");
    const prefix=await log({maxChars:100});
    expect(prefix).toMatchObject({nextOffset:100,truncated:true});
    const suffix=await log({offset:prefix.nextOffset});
    expect(prefix.stdout+suffix.stdout).toEqual((await log({})).stdout);
    expect(Buffer.byteLength(prefix.stdout+suffix.stdout)).toBe(large.logs?.[0]?.bytes);
    worker.changeDevice(false);worker.changeDevice(true);
    await expect(log({})).rejects.toThrow("引用");
    const wait=process.platform==="win32"?"Start-Sleep 8":"sleep 8";
    expect(await run(wait,500)).toMatchObject({timedOut:true});
    const ctl=new AbortController();
    const pending=expect(run(wait,30000,ctl.signal)).rejects.toThrow("停止");
    setTimeout(()=>ctl.abort(),150);
    await pending;
    const revoked=expect(run(wait)).rejects.toThrow("授权");
    setTimeout(()=>{worker.changeDevice(false);worker.changeDevice(true);},150);
    await revoked;
    expect(await run("echo again")).toMatchObject({code:0,stdout:expect.stringContaining("again")});
    expect(projects.list()).toEqual([]);
    worker.close();await expect.poll(()=>host.device(pc.deviceId)?.executionOnline).toBe(false);
    await expect(run("echo offline")).rejects.toThrow("离线");
  }finally{
    worker.close();old.close();await host.close();
    await (await import("./sandbox/manager")).resetSandboxState();
    vi.unstubAllEnvs();rmSync(root,{recursive:true,force:true});
  }
},50000);
