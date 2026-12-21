// Optional --tls-proxy rehearsal: real HTTPS on the client edge, streaming HTTP
// to the loopback host, and the same client request/PUT used by EasyMint settings.
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const https = require("node:https");
const path = require("node:path");
const {WebSocket} = require("ws");
const { setTimeout: delay } = require("node:timers/promises");

module.exports = async function rehearseProxy({ temp, upstream, archive, bundle, instanceId, from, b, a1, phone, restartTrusted,
  guardProxyPort,holdWorker,releaseWorker }) {
  const key = path.join(temp, "proxy.key"), cert = path.join(temp, "proxy-cert.pem");
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=127.0.0.1",
    "-addext", "subjectAltName=IP:127.0.0.1", "-keyout", key, "-out", cert], { stdio: "pipe", timeout: 10_000 });
  const certificate = fs.readFileSync(cert, "utf8"), modulePath = path.join(temp, "desktop-update.cjs");
  const project = path.resolve(__dirname, "..");
  // The client compilation includes the same native-module require resolution
  // as the product. Give these client adapters their installed dependencies.
  fs.symlinkSync(path.join(project, "node_modules"), path.join(temp, "node_modules"), "junction");
  await require("esbuild").build({
    stdin: { contents: 'export {rpcRequest} from "./app/main/services/mibo-link";export {uploadDesktopMiBoBundle} from "./app/main/services/mibo-desktop-bundle";',
      resolveDir: project },
    outfile: modulePath, platform: "node", bundle: true, logLevel: "silent",
  });
  const { rpcRequest, uploadDesktopMiBoBundle } = require(modulePath);
  let forwardedScheme = "https";
  let observer;
  // Model an nginx upstream read timeout with room for the 25s guard ping.
  const upstreamIdleMs = 32_000;
  const headersFor = request => {
    const headers = { ...request.headers, "x-forwarded-proto": forwardedScheme, "x-forwarded-for": request.socket.remoteAddress };
    delete headers.forwarded;
    return headers;
  };
  const proxy = https.createServer({ key: fs.readFileSync(key), cert: certificate }, (request, result) => {
    const headers = headersFor(request); // Do not accept the client's claimed forwarding chain.
    const forward = http.request(new URL(request.url, upstream), { method: request.method, headers }, response => {
      result.writeHead(response.statusCode, response.headers);
      response.pipe(result);
    });
    request.once("aborted", () => forward.destroy());
    forward.once("error", () => {
      if (!result.headersSent) result.writeHead(502, { "content-type": "application/json" });
      result.end('{"error":"Upstream temporarily unavailable"}');
    });
    request.pipe(forward);
  });
  proxy.on("upgrade",(request,socket,head)=>{
    if(request.url!=="/host-update/events"){socket.destroy();return;}
    const f=http.request(`http://127.0.0.1:${guardProxyPort}/host-update/events`,{headers:headersFor(request)});
    f.on("upgrade",(res,back,buffer)=>{
      socket.on("error",()=>back.destroy());back.on("error",()=>socket.destroy());
      socket.on("close",()=>back.destroy());back.on("close",()=>socket.destroy());
      const lines=[];for(let i=0;i<res.rawHeaders.length;i+=2)lines.push(res.rawHeaders[i]+": "+res.rawHeaders[i+1]);
      socket.write("HTTP/1.1 101 Switching Protocols\r\n"+lines.join("\r\n")+"\r\n\r\n");
      if(buffer.length)socket.write(buffer);if(head.length)back.write(head);
      let idle;
      const armIdle = () => {
        clearTimeout(idle);
        idle = setTimeout(() => back.destroy(), upstreamIdleMs);
        idle.unref();
      };
      back.on("data", armIdle);
      back.once("close", () => clearTimeout(idle));
      armIdle();
      socket.pipe(back).pipe(socket);
    });
    f.on("response",res=>{res.resume();socket.end(`HTTP/1.1 ${res.statusCode} Refused\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`);});
    f.on("error",()=>socket.end("HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n"));
    f.end();
  });
  await new Promise((resolve, reject) => { proxy.once("error", reject); proxy.listen(0, "127.0.0.1", resolve); });
  try {
    const url = "https://127.0.0.1:" + proxy.address().port;
    const desktop = (who, device = who) => ({ ...who, deviceCredential: device.deviceCredential, url, certificate });
    const status = (who = b, device = who) => rpcRequest(url, "/host-update/status", who.credential, { instanceId, bundle, progress: true }, certificate, 6000, device.deviceCredential);
    const upload = (who = b, device = who) => uploadDesktopMiBoBundle(desktop(who,device), { manifest: bundle, archive }, new AbortController().signal);
    await assert.rejects(rpcRequest(url, "/status", b.credential), /certificate/i);
    const noTrust = await rpcRequest(url, "/status", b.credential, undefined, certificate);
    assert.equal(noTrust.instanceId, instanceId);assert.equal(noTrust.hostUpdateEvents,undefined);
    // Chat/status on this reverse proxy already worked. Updating must require explicit
    // trust and the HTTPS forwarding assertion, on both discovery and upload.
    for (const command of [status, upload]) await assert.rejects(command(), /加密连接/);
    await restartTrusted();
    forwardedScheme = "http";
    for (const command of [status, upload]) await assert.rejects(command(), /加密连接/);
    forwardedScheme = "https";
    const offer = await status();
    assert.equal(offer.current, from);
    assert.equal(offer.available, bundle.version);
    for (const command of [status, upload]) await assert.rejects(command(b, a1), /设备凭据不匹配/);
    await assert.rejects(status(phone), /设备凭据/);
    await assert.rejects(upload(phone, b), /设备凭据不匹配/);
    const advertised=await rpcRequest(url,"/status", b.credential, undefined, certificate);
    assert.deepEqual(advertised.hostUpdateEvents,{protocol:1});
    const frames=[];
    observer=new WebSocket(url.replace(/^https:/,"wss:")+"/host-update/events",{ca:certificate,headers:{authorization:"Bearer "+a1.credential,
      "x-easymint-update-device":a1.deviceCredential,"x-easymint-update-instance":instanceId}});
    observer.on("message",raw=>frames.push(JSON.parse(raw.toString())));
    let pings = 0;
    observer.on("ping", () => { pings++; });
    await new Promise((resolve,reject)=>{observer.once("open",resolve);observer.once("error",reject);});
    observer.on("error",()=>{});
    holdWorker();
    assert.equal((await upload()).phase, "preparing");
    const deadline = Date.now() + 14 * 60_000;
    let restarting;
    for(;;){
      restarting = frames.find(f=>!f.workerReady&&f.state.step==="restarting"&&f.state.instanceId===instanceId);
      if(restarting)break;
      if(observer.readyState!==WebSocket.OPEN||Date.now()>deadline)throw Error("Independent WSS did not observe worker restart");
      await delay(100);
    }
    assert(restarting.state.updateId);
    const pingsAtRestart = pings;
    await delay(upstreamIdleMs + 2_000);
    assert.equal(observer.readyState, WebSocket.OPEN);
    assert(pings > pingsAtRestart, "guard ping should keep the quiet proxied update alive");
    assert(!frames.some(f => f.state.updateId === restarting.state.updateId && f.state.phase === "succeeded"));
    releaseWorker();
    for (;;) {
      const view = await status(a1).catch(() => undefined);
      if (view?.phase === "failed") throw Error(view.error);
      if (view?.phase === "succeeded") {
        assert.equal(view.instanceId, instanceId);
        assert.equal(view.current, bundle.version);
        assert.equal(view.updateId, restarting.state.updateId);
        assert.equal(view.triggeredBy.deviceId, b.deviceId);
        assert.equal(view.transfer.receivedBytes, bundle.size);
        const observed = await rpcRequest(url, "/status", a1.credential, undefined, certificate);
        assert.equal(observed.instanceId, instanceId);
        assert.equal(observed.hostRuntime.version, "mibo/" + bundle.version);
        assert.equal(observer.readyState,WebSocket.OPEN);
        break;
      }
      if (Date.now() > deadline) throw Error("No verified final version through the trusted HTTPS proxy");
      await delay(200);
    }
  } finally {
    releaseWorker();
    observer?.terminate();
    await new Promise(resolve => { proxy.close(resolve); proxy.closeAllConnections(); });
  }
};
