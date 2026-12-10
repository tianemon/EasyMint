import {z} from "zod";
import type {MintBotCompanionState} from "../../shared/mintbot";

const shape=z.object({generation:z.string().max(128),phase:z.enum(["idle","working","reviewing","waiting"]),
  notice:z.object({sequence:z.number().int().nonnegative(),outcome:z.enum(["completed","failed"])}).optional()});
const idle:MintBotCompanionState={generation:"",phase:"idle"};

/** The desktop actor receives no host transcript, titles or tool data, just the animation phase. */
export class MiBoActorFeed {
  private current=idle;
  private revision=0;
  private pending?:Promise<MintBotCompanionState>;
  private again=false;
  private timer?:ReturnType<typeof setTimeout>;
  constructor(private active:()=>boolean,private read:()=>Promise<unknown>,private send:(s:MintBotCompanionState)=>void){}
  accept(raw:unknown, pushed=true){
    if(!this.active())return;
    const parsed=shape.safeParse(raw);
    if(!parsed.success)return;
    if(pushed){clearTimeout(this.timer);this.timer=undefined;}
    this.revision++;
    const next=parsed.data,old=this.current;
    if(next.generation===old.generation && next.phase===old.phase && next.notice?.sequence===old.notice?.sequence &&
      next.notice?.outcome===old.notice?.outcome)return;
    this.send(this.current=next);
  }
  reset(){
    clearTimeout(this.timer);this.timer=undefined;
    this.pending=undefined;this.again=false;this.revision++;
    this.current=idle;
    if(this.active())this.send(idle);
  }
  /** Older hosts gate pushes on their profile style. Refresh only on real changes, not a timer. */
  changed(){
    if(!this.active() || this.timer)return;
    this.timer=setTimeout(()=>{this.timer=undefined;void this.snapshot(true);},160);
    this.timer.unref?.();
  }
  snapshot(changed=false):Promise<MintBotCompanionState>{
    if(!this.active())return Promise.resolve(idle);
    if(this.pending){this.again ||= changed;return this.pending;}
    const version=this.revision;
    const job=this.read().then(raw=>{
      if(version===this.revision)this.accept(raw,false);
    }).catch(()=>{/* Keep the confirmed phase until the next event or explicit disconnect. */}).finally(()=>{
      if(this.pending!==job)return;
      this.pending=undefined;
      if(this.again){this.again=false;void this.snapshot();}
    }).then(()=>this.current);
    this.pending=job;return job;
  }
}
