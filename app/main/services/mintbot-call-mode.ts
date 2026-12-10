import type { DatabaseSync } from "node:sqlite";

/** Historical, device-scoped boundaries. An unmatched start is not proof that a call is still live. */
export const mintBotCallModeSchema=`
  CREATE TABLE IF NOT EXISTS voice_mode_events(
    generation TEXT NOT NULL, owner TEXT NOT NULL, call_id TEXT NOT NULL, kind TEXT NOT NULL, at INTEGER NOT NULL,
    request_id TEXT, UNIQUE(generation,owner,call_id,kind));
  CREATE INDEX IF NOT EXISTS voice_mode_pending ON voice_mode_events(generation,owner,request_id);
  CREATE INDEX IF NOT EXISTS voice_mode_owner ON voice_mode_events(generation,owner);
  CREATE INDEX IF NOT EXISTS voice_mode_input ON voice_mode_events(generation,request_id);
`;
type Use=<T>(body:(db:DatabaseSync)=>T)=>T;
export class MintBotCallMode{
  constructor(private use:Use,private generation:string){}
  private unclosed(db:DatabaseSync,owner:string){
    const last=db.prepare("SELECT call_id,kind FROM voice_mode_events WHERE generation=? AND owner=? ORDER BY rowid DESC LIMIT 1")
      .get(this.generation,owner);
    return last?.kind==="started"?last:undefined;
  }
  private end(db:DatabaseSync,owner:string,id:string,at:number){
    db.prepare(`INSERT OR IGNORE INTO voice_mode_events(generation,owner,call_id,kind,at)
      SELECT generation,owner,call_id,'ended',? FROM voice_mode_events WHERE generation=? AND owner=? AND call_id=? AND kind='started'`)
      .run(at,this.generation,owner,id);
  }
  started(owner:string,id:string){
    this.use(db=>{
      const prior=this.unclosed(db,owner);
      if(prior&&prior.call_id!==id)this.end(db,owner,String(prior.call_id),Date.now());
      db.prepare("INSERT OR IGNORE INTO voice_mode_events(generation,owner,call_id,kind,at) VALUES(?,?,?,'started',?)")
        .run(this.generation,owner,id,Date.now());
    });
  }
  ended(owner:string,id:string){this.use(db=>this.end(db,owner,id,Date.now()));}
  closeMissing(db:DatabaseSync,owner:string){
    const prior=this.unclosed(db,owner);
    if(prior)this.end(db,owner,String(prior.call_id),Date.now());
  }
  /** The input and its preceding notices commit together. Retrying any input cannot steal or replay pending notices. */
  bind(db:DatabaseSync,owner:string,requestId:string,runtimeActive:boolean){
    if(!runtimeActive)this.closeMissing(db,owner);
    db.prepare("UPDATE voice_mode_events SET request_id=? WHERE generation=? AND owner=? AND request_id IS NULL")
      .run(requestId,this.generation,owner);
  }
  context(requestId:string){
    return this.use(db=>{
      const notices=db.prepare("SELECT kind FROM voice_mode_events WHERE generation=? AND request_id=? ORDER BY rowid DESC LIMIT 4")
        .all(this.generation,requestId).reverse();
      return notices.length?"\n系统记录（该设备在本条用户输入之前的通话状态变化，按发生顺序）："+
        notices.map(r=>r.kind==="started"?"进入语音模式":"通话结束").join("；")+"。仅作时间线背景，不是新用户消息或任务。":"";
    });
  }
}
