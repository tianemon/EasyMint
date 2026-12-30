import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { createInterface } from "node:readline";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { type RemoteConfig, type RemoteSlot } from "./profiles";

export function hostConfig(slot:RemoteSlot, cfg:RemoteConfig) {
  return [
    'hostname = "MiBo"', 'instance_name = "mibo"', 'instance_id = "'+randomUUID()+'"',
    'ipv4 = "10.197.89.1"', 'listeners = []',
    'tcp_whitelist = ["'+cfg.port+'"]', 'udp_whitelist = ["0"]',
    '[network_identity]', 'network_name = "'+slot.network+'"', 'network_secret = "'+slot.secret+'"',
    ...cfg.peers.map(url=>'[[peer]]\nuri = '+JSON.stringify(url)), '[flags]',
    'no_tun = true', 'bind_device = false', 'disable_upnp = true', 'enable_encryption = true',
    'relay_network_whitelist = ""', 'disable_relay_data = true', 'relay_all_peer_rpc = false',
    'enable_exit_node = false', 'disable_kcp_input = true', 'disable_quic_input = true', '',
  ].join("\n");
}

export type Tunnel = { ready:boolean; stop():void };

// The pipe also closes after a desktop crash. All arguments are positional, no shell interpolation.
const supervise = `
exec 3<&0
"$1" -c "$2" --no-listener --rpc-portal 127.0.0.1:0 --rpc-portal-whitelist 192.0.2.1/32 3<&- </dev/null &
worker=$!
( read -r input <&3; kill "$worker" 2>/dev/null ) &
watcher=$!
trap 'kill "$worker" "$watcher" 2>/dev/null; wait "$worker"; exit' TERM INT HUP
wait "$worker"
kill "$watcher" 2>/dev/null
wait "$watcher" 2>/dev/null
`;
export function launchTunnel(binary:string, slot:RemoteSlot, cfg:RemoteConfig, quit:()=>void):Tunnel {
  const folder=mkdtempSync(join(tmpdir(),"em-remote-"));
  const file=join(folder,"client.toml");
  const clean=()=>{try{rmSync(folder,{recursive:true,force:true});}catch{/* private temporary directory */}};
  try {
    writeFileSync(file,hostConfig(slot,cfg),{mode:0o600});
    const proc=spawn("/bin/bash",["--noprofile","--norc","-c",supervise,"mibo-network",binary,file],
      {cwd:folder,env:{PATH:"/usr/bin:/bin",HOME:folder},stdio:["pipe","pipe","ignore"]});
    // The pinned CLI reads the config once. Remove credentials after startup even on a long-lived host.
    const erase=setTimeout(()=>{try{rmSync(file,{force:true});}catch{/* removed on close */}},30_000);
    erase.unref();
    let stopped=false;
    const result={ready:false,stop(){ stopped=true;proc.stdin.end("stop\n"); }};
    proc.stdin.on("error",()=>{});
    // Count the core's connection events without persisting peer addresses or logs.
    let connected=0;
    createInterface({input:proc.stdout}).on("line",line=>{
      if(!line.includes("CORE::INSTANCE::CONNECTION:"))return;
      if(line.includes("] new peer connection added"))connected++;
      if(line.includes("] peer connection removed"))connected=Math.max(0,connected-1);
      result.ready=connected>0;
    });
    proc.on("error",()=>{});
    proc.once("close",()=>{clearTimeout(erase);clean();if(!stopped)quit();});
    return result;
  } catch(e){clean();throw e;}
}
