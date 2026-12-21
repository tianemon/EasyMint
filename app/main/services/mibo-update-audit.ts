import {readFileSync} from "node:fs";
import path from "node:path";
import {z} from "zod";
import {atomicWrite} from "./native-config-storage";
import {miBoHostUpdateStep,miBoHostUpdateRollback,miBoHostUpdateActor,miBoHostUpdateTransfer,miBoUpdateVersion,
  type MiBoHostUpdateActor,type MiBoHostUpdateStep,type MiBoHostUpdateRollback,type MiBoHostUpdateState} from "../../shared/mibo-host-update";

export class MiBoUpdateFault extends Error {}
const attemptSchema=z.object({
  updateId:z.uuid(),target:miBoUpdateVersion,triggeredBy:miBoHostUpdateActor,step:miBoHostUpdateStep,
  targetGuard:miBoUpdateVersion.optional(),
  failedStep:miBoHostUpdateStep.optional(),rollback:miBoHostUpdateRollback.optional(),transfer:miBoHostUpdateTransfer,
  outcome:z.enum(["succeeded","failed"]).optional(),
}).strict();
type Attempt=z.infer<typeof attemptSchema>;
const entry=z.object({
  at:z.number().int().nonnegative(),updateId:z.uuid(),target:miBoUpdateVersion,triggeredBy:miBoHostUpdateActor,step:miBoHostUpdateStep,
  targetGuard:miBoUpdateVersion.optional(),
  event:z.enum(["accepted","step","rollback","failed","succeeded"]),rollback:miBoHostUpdateRollback.optional(),
  failure:z.string().max(768).optional(),
}).strict();
const auditSchema=z.object({schema:z.literal(1),last:attemptSchema.optional(),events:z.array(entry).max(128)}).strict();
type Audit=z.infer<typeof auditSchema>;
type View=Pick<MiBoHostUpdateState,"updateId"|"step"|"transfer"|"failedStep"|"rollback"|"triggeredBy">;

// The supervisor is the only writer. A separate audit file preserves the old
// persistent active-generation schema; older clients can keep using the old wire shape.
export class MiBoUpdateAudit {
  private readonly file:string;
  private audit:Audit;
  constructor(folder:string,private readonly changed:()=>void=()=>{}){
    this.file=path.join(folder,"progress.json");
    try{this.audit=auditSchema.parse(JSON.parse(readFileSync(this.file,"utf8")));}
    catch{this.audit={schema:1,events:[]};}
  }
  get last():Readonly<Attempt>|undefined{return this.audit.last;}
  snapshot():View {
    const current=this.audit.last;
    if(!current)return {};
    const {target:_target,targetGuard:_targetGuard,outcome:_outcome,...progress}=current;
    return progress;
  }
  start(updateId:string,target:string,triggeredBy:MiBoHostUpdateActor,totalBytes:number,targetGuard?:string){
    this.record({updateId,target,targetGuard,triggeredBy,step:"receiving",transfer:{receivedBytes:0,totalBytes}},"accepted");
  }
  bytes(updateId:string,receivedBytes:number) {
    const current=this.audit.last;
    if(current?.updateId===updateId && current.step==="receiving" &&
       receivedBytes>current.transfer.receivedBytes && receivedBytes<=current.transfer.totalBytes){
      // Live UI counters are never persisted on each network chunk.
      this.audit.last={...current,transfer:{...current.transfer,receivedBytes}};
      this.changed();
    }
  }
  step(step:MiBoHostUpdateStep){
    const current=this.audit.last;
    if(!current || current.step===step)return;
    this.record({...current,step,...(step==="received"?{transfer:{...current.transfer,receivedBytes:current.transfer.totalBytes}}:{})},"step");
  }
  rolledBack(rollback:MiBoHostUpdateRollback){
    if(this.last && this.last.rollback!==rollback)this.record({...this.last,rollback},"rollback");
  }
  finish(event:"succeeded"|"failed",failure?:string){
    if(!this.last)return;
    this.record({...this.last,outcome:event,failedStep:event==="failed"?this.last.step:undefined},event,failure);
  }
  private record(last:Attempt,event:z.infer<typeof entry>["event"],failure?:string){
    // Only the latest transaction is necessary for reconnect/resume. Preserve
    // the empty legacy array for older readers; do not append a second event log.
    const next:Audit={schema:1,last,events:[]};
    // Do not accept an action whose initial acknowledgement cannot be persisted.
    // Later audit I/O should never prevent the service from finishing or rolling back.
    try{atomicWrite(this.file,JSON.stringify(next));}
    catch(error){if(event==="accepted")throw error;}
    this.audit=next;
    this.changed();
  }
}
