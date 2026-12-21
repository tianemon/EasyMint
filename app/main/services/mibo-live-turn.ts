import { randomUUID } from "node:crypto";
import {voiceArchiveFragmentLimit,voiceArchiveTextByteLimit,voiceFragment,type VoiceFragment,type VoiceCallState} from "../../shared/mibo-voice";

export class LiveTurn {
  readonly id=randomUUID();
  readonly fragments:VoiceFragment[]=[];
  private seen=new Set<string>();
  private archiveTextBytes=0;
  private archiveLimited=false;
  get transcriptLimited(){return this.archiveLimited;}
  private candidate?:{id:string;offset:number;scopeOffset:number};
  private admitted=new Map<string,{id:string;offset:number;requestId:string}>();
  constructor(private readonly automatic=false){}
  get transcriptRevision(){return this.revision;}
  private latestUnconsumed(){
    let last=this.fragments.length-1;
    while(last>=0&&this.fragments[last]?.role!=="user")last--;
    const offset=this.fragments[last]?.end;
    if(offset===undefined||offset<=this.consumedUntil||this.archiveLimited)return;
    const matching=this.candidateFragments(offset);
    const text=matching.map(fragment=>fragment.text).join("").trim();
    return text?{offset,text}:undefined;
  }
  afterAdmitted(offset:number) {
    return this.consumedUntil>=0&&offset<=this.consumedUntil+3_000&&!this.latestUnconsumed();
  }
  private delegated=new Set<string>();
  private consumedUntil=-1;
  private lastSpokenAt=0;
  private revision=0;
  private phase:VoiceCallState["phase"]="connecting";
  private heard:VoiceCallState["heard"]="unknown";
  private error?:string;
  private notice?:VoiceCallState["notice"];

  private candidateFragments(offset:number,scopeOffset=offset) {
    const pending=this.fragments.filter(p=>p.role==="user"&&p.end>this.consumedUntil)
      .sort((a,b)=>a.start-b.start||a.end-b.end);
    const newest=pending.at(-1);
    // A provider event gives a timeline position, not a transcript turn ID.
    // Keep the elapsed-pause-independent utterance after the last spoken
    // exchange, but don't promote stale speech when the native event has no
    // matching current transcript. This also admits late transcript deltas.
    if(!newest)return [];
    const exchange=this.automatic
      ?this.fragments.reduce((end,row)=>row.role==="assistant"&&row.end<=newest.start&&row.end<=scopeOffset
        ?Math.max(end,row.end):end,this.consumedUntil)
      :this.consumedUntil;
    const scoped=pending.filter(row=>row.end>exchange);
    // Require an anchor close to the native event, not every continuation
    // fragment. A caller can keep qualifying or correcting the same request.
    return scoped.some(row=>row.start<scopeOffset+7_500&&row.end>=scopeOffset-3_000)?scoped:[];
  }

  state(includeFragments=true):VoiceCallState {
    const candidate=this.candidate;
    const raw=candidate?this.candidateFragments(candidate.offset,candidate.scopeOffset).map(p=>p.text).join(""):"";
    const transcript=this.automatic?raw:raw.trim();
    return {id:this.id,phase:this.phase,fragments:includeFragments?this.fragments.slice():[],heard:this.heard,
      ...(candidate&&transcript.trim()?{pending:{id:candidate.id,revision:this.revision,text:transcript}}:{}),
      ...(this.admitted.size?{submitted:[...this.admitted.keys()].at(-1)}:{}),...(this.error?{error:this.error}:{}),...(this.notice?{notice:this.notice}:{})};
  }

  connected() {if(this.phase==="connecting")this.phase="connected";}
  finish(){if(this.phase!=="ended"){this.phase="finishing";this.candidate=undefined;}}
  end(error?:string) {this.error=error;this.phase="ended";this.candidate=undefined;}
  noteAudio() {this.lastSpokenAt=Date.now();}
  interrupt() {this.heard="interrupted";this.lastSpokenAt=0;}
  recentAudio() {return this.lastSpokenAt>0&&Date.now()-this.lastSpokenAt<1500;}

  transcript(data: {id:string;role:VoiceFragment["role"];text:string;start:number;end:number}):boolean {
    if(this.phase==="ended"||this.seen.has(data.id)||!voiceFragment.safeParse(data).success)return false;
    if(this.archiveLimited)return false;
    const bytes=Buffer.byteLength(data.text);
    if(this.fragments.length>=voiceArchiveFragmentLimit||this.archiveTextBytes+bytes>voiceArchiveTextByteLimit){
      this.archiveLimited=true;
      this.error="本次通话的转写记录已达存储上限，后续交接不会提交。可结束通话后重新拨打";
      this.candidate=undefined;
      return false;
    }
    this.archiveTextBytes+=bytes;
    this.seen.add(data.id);
    this.fragments.push(data);
    if(data.role==="user")++this.revision;
    return true;
  }

  delegate(id:string,offset:number) {
    if(this.phase!=="connected"||this.archiveLimited||this.delegated.has(id)||offset<=this.consumedUntil)return;
    if(!id||id.length>200||!Number.isSafeInteger(offset)||offset<0)return;
    if(this.candidate){
      if(!this.automatic||this.candidate.id===id||this.candidate.offset>=offset)return;
      this.delegated.add(this.candidate.id);
    }
    this.notice=undefined;
    this.candidate={id,offset,scopeOffset:this.candidate?.scopeOffset??offset};
    return true;
  }
  dismissCandidate(id:string){
    if(this.candidate?.id!==id)return false;
    this.delegated.add(id);
    this.consumedUntil=Math.max(this.consumedUntil,this.candidate.offset);
    this.candidate=undefined;return true;
  }
  expireUnmatched(id:string) {
    if(this.phase!=="connected"||this.candidate?.id!==id||this.state(false).pending)return false;
    this.delegated.add(id);
    this.candidate=undefined;
    this.notice={id,kind:"transcriptMissing"};
    return true;
  }
  expireResult(requestId:string){
    if(!this.settled(requestId))return false;
    this.notice={id:requestId,kind:"resultWaitTimedOut"};
    return true;
  }

  resultDeliveryFailed(requestId:string){
    this.notice={id:requestId,kind:"resultDeliveryFailed"};
  }

  confirm(id:string,revision:number,text:string) {
    const previous=this.candidate,pending=this.state(false).pending;
    if(this.phase!=="connected"||!previous||!pending||id!==previous.id||revision!==pending.revision)
      throw new Error("转写有新内容，请核对最新版后再提交。");
    if(!text.trim()||text.length>24_000)throw new Error("这条语音请求过长，尚未提交。可在聊天中发送完整内容");
    this.delegated.add(id);
    const matched=this.candidateFragments(previous.offset,previous.scopeOffset);
    const end=Math.max(previous.offset,...matched.map(x=>x.end));
    this.consumedUntil=Math.max(this.consumedUntil,end);
    this.candidate=undefined;
    const fragments=(this.automatic?text:text.trim())===pending.text?matched.map(p=>p.id):[];
    const request={id,offset:previous.offset,requestId:randomUUID()};
    this.admitted.set(request.requestId,request);
    return {...request,fragments};
  }

  settled(requestId: string) {
    return this.admitted.delete(requestId);
  }
}
