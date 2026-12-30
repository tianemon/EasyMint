import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";

// Only a currently advertised community TCP relay from the reviewed set can enter a config.
// Never treat directory text as TOML, a download URL, or a list of local network destinations.
const approved = [
  "bd01894b1966c523c8b151280a8f9f4b2b4ee566761512b80d3e298e56d7024b",
  "3349662da44bea5f40df69652e7de1e928ba0db47398b5258c4a3eada4fff54a",
  "ca20654890a50765fc6eb4fdeb325716a93da0599d171cb18b0f368925545f65",
  "19893de340445ec79abf63d91cbda6b0f0cbe7fc4796a6cb425d57753403fd43",
];
const hash = (value:string) => createHash("sha256").update(value).digest("hex");
export const relay = z.string().regex(/^tcp:\/\/[a-z0-9.-]+:11010$/).refine(v=>approved.includes(hash(v)));
export function selectRelays(raw:unknown) {
  const page=z.object({publicGroupList:z.array(z.object({monitorList:z.array(z.object({name:z.string()}))}))}).parse(raw);
  const online=new Map<string,string>();
  for(const {monitorList} of page.publicGroupList) for(const {name} of monitorList) {
    const url=name.match(/^(?:\[我的\])?(tcp:\/\/[a-z0-9.-]+:11010)（[^）]*\/\s*可中转）/u)?.[1];
    if(url && relay.safeParse(url).success)online.set(hash(url),url);
  }
  return approved.flatMap(id=>online.has(id)?[online.get(id)!]:[]).slice(0,2);
}

const config=z.object({
  revision:z.uuid(), port:z.int().min(1024).max(65535),
  fingerprint:z.string().regex(/^[0-9a-f]{64}$/), peers:z.array(relay).min(1),
});
export type RemoteConfig=z.infer<typeof config>;
export const control=z.discriminatedUnion("enabled",[
  z.strictObject({enabled:z.literal(false),instanceId:z.uuid()}),
  z.strictObject({enabled:z.literal(true),instanceId:z.uuid(),config}),
]);
const key=z.string().regex(/^[a-f0-9]{64}$/);
const slot=z.object({device:z.uuid(),secret:key,network:key,hash:key,ack:z.string().nullable()});
export type RemoteSlot=z.infer<typeof slot>;

// The worker owns mutations. The desktop reads this from the same local pairing DB
// so a worker replacement doesn't tear down the recovery path.
export class RemoteProfiles {
  constructor(private db:DatabaseSync, readonly instanceId:string) {}
  initialize(){
    this.db.exec(`CREATE TABLE IF NOT EXISTS remote_config(instance TEXT PRIMARY KEY, enabled INTEGER NOT NULL, body TEXT);
      CREATE TABLE IF NOT EXISTS remote_phones(device TEXT PRIMARY KEY, instance TEXT NOT NULL,
        client_hash TEXT NOT NULL, secret TEXT NOT NULL, network TEXT NOT NULL, ack TEXT);
      CREATE TRIGGER IF NOT EXISTS remote_phone_removed AFTER DELETE ON clients
        WHEN old.role='desktop' BEGIN DELETE FROM remote_phones WHERE device=old.device; END;`);
  }
  settings(){
    const row=this.db.prepare("SELECT enabled,body FROM remote_config WHERE instance=?").get(this.instanceId);
    if(!row?.body)return;
    try{return {enabled:row.enabled===1,config:config.parse(JSON.parse(String(row.body)))};}
    catch{return undefined;} // Never lose LAN access to a corrupt optional profile.
  }
  change(input:z.infer<typeof control>){
    if(input.instanceId!==this.instanceId)throw Error("MiBo 主机已变化。");
    if(input.enabled) this.db.prepare("INSERT OR REPLACE INTO remote_config VALUES(?,1,?)").run(this.instanceId, JSON.stringify(input.config));
    else this.db.prepare("UPDATE remote_config SET enabled=0 WHERE instance=?").run(this.instanceId);
  }
  status(device:string){
    const saved=this.settings();
    if(!saved?.enabled)return {version:1,enabled:false};
    const row=this.db.prepare("SELECT ack FROM remote_phones WHERE instance=? AND device=?").get(this.instanceId,device);
    return {version:1,enabled:true,revision:saved.config.revision,acknowledged:row?.ack===saved.config.revision};
  }
  profile(device:string){
    const saved=this.settings();
    if(!saved?.enabled)throw Error("远程访问未开启。");
    const secret=()=>randomBytes(32).toString("hex");
    this.db.prepare(`INSERT OR IGNORE INTO remote_phones(device,instance,client_hash,secret,network)
      SELECT device,?,hash,?,? FROM clients WHERE device=? AND role='desktop'`).run(this.instanceId,secret(),secret(),device);
    const row=this.phones().find(r=>r.device===device);
    if(!row)throw Error("设备配对已解除。");
    return {version:1,instanceId:this.instanceId,deviceId:device,network:row.network,secret:row.secret,...saved.config};
  }
  acknowledge(device:string,revision:string){
    if(this.status(device).revision!==revision)return false;
    return this.db.prepare("UPDATE remote_phones SET ack=? WHERE device=? AND instance=?").run(revision,device,this.instanceId).changes===1;
  }
  pendingDevices(owner:string,revision:string){
    return this.db.prepare(`SELECT c.device FROM clients c
      LEFT JOIN remote_phones p ON p.device=c.device AND p.instance=? AND p.client_hash=c.hash
      WHERE c.role='desktop' AND c.device<>? AND (c.platform IS NULL OR p.device IS NOT NULL)
      AND (p.ack IS NULL OR p.ack<>?)`).all(this.instanceId,owner,revision).map(row=>String(row.device));
  }
  phones(){
    return this.db.prepare(`SELECT p.device,p.secret,p.network,p.ack,c.hash FROM remote_phones p
      JOIN clients c ON p.device=c.device AND c.hash=p.client_hash AND c.role='desktop'
      WHERE p.instance=?`).all(this.instanceId).map(r=>slot.parse(r));
  }
  authorized(bearer:string|undefined){
    if(!bearer?.startsWith("Bearer ") || bearer.length>512)return false;
    return !!this.db.prepare(`SELECT 1 FROM remote_phones p JOIN clients c ON p.device=c.device AND c.hash=p.client_hash
      JOIN remote_config r ON p.instance=r.instance WHERE p.instance=? AND c.role='desktop' AND c.hash=? AND r.enabled=1`)
      .get(this.instanceId,hash(bearer.slice(7)));
  }
}
export function makeConfig(port:number,fingerprint:string,peers:string[]):RemoteConfig{
  return config.parse({revision:randomUUID(),port,fingerprint,peers});
}
