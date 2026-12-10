import {EventEmitter} from "node:events";
import {z} from "zod";

export const LIVE_RTC_ENDPOINT = "https://api.openai.com/v1/live/sessions";
const sdpSchema=z.string().min(30).max(96*1024).startsWith("v=0").refine(s=>/(?:^|\n)m=audio /u.test(s)&&/(?:^|\n)m=application /u.test(s));
const answer=z.object({session:z.object({id:z.string().min(1).max(200)}),transport:z.object({sdp:sdpSchema})});
export const rtcProviderEvents=new Set<string>([
  "session.started","session.closed","session.delegation.created",
  "session.input_transcript.delta","session.output_transcript.delta",
  "session.thinking.appended","session.commentary.appended","session.instructions.appended","error",
]);

/** The renderer owns only microphone/media and the narrow data-channel relay.
 * HTTP negotiation is against the fixed GPT-Live endpoint in the main process. */
export class MiBoRtcWire extends EventEmitter {
  readyState=0;
  readonly bufferedAmount=0;
  private readonly abort=new AbortController();
  private offered=false;
  private remoteSessionId?:string;
  constructor(private push:(json:string|null)=>void){
    super();
  }
  async negotiate(sdp:unknown,key:string,session:unknown,fetcher=fetch):Promise<string>{
    const offer=sdpSchema.parse(sdp);
    if(this.offered||this.readyState!==0)throw new Error("WebRTC 通话已经协商或结束。");
    this.offered=true;
    const response=await fetcher(LIVE_RTC_ENDPOINT,{
      method:"POST",redirect:"error",headers:{Authorization:"Bearer "+key,"Content-Type":"application/json"},
      body:JSON.stringify({session,transport:{type:"webrtc",sdp:offer}}),
      signal:AbortSignal.any([this.abort.signal,AbortSignal.timeout(10000)]),
    });
    if(!response.ok)throw new Error(`OpenAI WebRTC 建连失败（${response.status}）。`);
    const result=answer.parse(await response.json());
    if(this.readyState!==0||this.abort.signal.aborted)throw new Error("WebRTC 通话已结束。");
    this.remoteSessionId=result.session.id;
    return result.transport.sdp;
  }
  ready(){
    if(this.remoteSessionId&&this.readyState===0)this.readyState=1;
  }
  accept(raw:unknown){
    if(this.readyState!==1||typeof raw!=="string"||raw.length>256*1024)return;
    try{
      const data=JSON.parse(raw) as {type?:unknown;session?:{id?:unknown}}|null;
      if(!data||typeof data.type!=="string"||!rtcProviderEvents.has(data.type))return;
      if(data.type==="session.started"&&data.session?.id!==this.remoteSessionId)return;
      this.emit("message",raw);
    }catch{/* invalid data is not forwarded */}
  }
  send(data:string){if(this.readyState===1)this.push(data);}
  disconnected(){
    if(this.readyState===3)return;
    this.readyState=3;this.abort.abort();this.emit("close");
  }
  terminate(){
    if(this.readyState===3)return;
    this.readyState=3;this.abort.abort();this.push(null);this.emit("close");
  }
}
