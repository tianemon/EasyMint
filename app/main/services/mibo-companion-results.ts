import type {MintBotView} from "../../shared/mintbot";

type Snapshot=Pick<MintBotView,"generation"|"sequence"|"replyCount"|"messages"|"target"|"busy">;
export interface CompanionResult {
  text:string;
  reply:(text:string,requestId:string)=>Promise<void>;
}

// A new connection/generation always starts with a silent baseline. In particular,
// neither cached pages nor socket replay on reconnect are desktop notifications.
export class CompanionResults {
  private last?:{generation:string;count:number;refs:Set<string>};
  reset(){this.last=undefined;}
  observe(view:Snapshot){
    if(!view.generation||!Number.isSafeInteger(view.replyCount)||!Array.isArray(view.messages))return;
    const previous=this.last;
    this.last={generation:view.generation,count:view.replyCount,refs:new Set(view.messages.map(row=>row.ref))};
    if(!previous||previous.generation!==view.generation||view.replyCount<=previous.count)return;
    let tail=view.messages.length-1;
    while(tail>=0&&!previous.refs.has(view.messages[tail].ref))tail--;
    if(tail<0&&previous.refs.size&&view.messages.length)return; // no known overlap: treat as a new baseline
    return view.messages.slice(tail+1).reverse().find(row=>{
      if(row.role!=="assistant"||row.issue||!row.text?.trim()||row.ref.startsWith(view.generation+":ack/"))return false;
      // While a turn is still running the timeline may also contain intermediate
      // tool-use prose. Only a final reply / published result is actionable.
      return !!row.replyToRequestId||!!row.noticeId||row.ref.startsWith(view.generation+":voice/")||!view.busy;
    });
  }
}
