import {EventEmitter} from "node:events";
import WebSocket from "ws";

const media=(s:string,type:string)=>new RegExp("(?:^|\\n)m="+type+" ").test(s);
function sdp(value:unknown):value is string {
  return typeof value==="string"&&value.length<=96*1024&&value.startsWith("v=0")
    &&["audio","video","application"].every(type=>media(value,type));
}

/** BaiLian's WS only carries signaling/control. Both audio directions use SRTP. */
export class QwenRtcWire extends EventEmitter {
  readyState=0;
  private control?:WebSocket;
  private answered?:string;
  private rejectOffer?:()=>void;
  private timer?:ReturnType<typeof setTimeout>;
  constructor(private push:(json:string|null)=>void){super();}
  negotiate(offer:unknown,endpoint:string,key:string,update:{session:object}):Promise<string>{
    if(!sdp(offer)||this.readyState!==0||this.control)throw Error("百炼 WebRTC Offer 无效或会话已关闭。");
    const ws=this.control=new WebSocket(endpoint,{headers:{Authorization:"Bearer "+key},handshakeTimeout:10000,maxPayload:512*1024,followRedirects:false});
    return new Promise((resolve,reject)=>{
      this.rejectOffer=()=>reject(Error("百炼 WebRTC 控制连接未能完成协商。"));
      this.timer=setTimeout(()=>this.terminate(),12000);
      ws.once("open",()=>ws.send(JSON.stringify({...update,session:{...update.session,transport:{type:"rtc",sdp:offer}}})));
      ws.on("message",raw=>{
        let d;try{d=JSON.parse(String(raw));}catch{return;}
        if(!d||typeof d.type!=="string")return;
        if(!this.answered){
          if(d.type==="error"){this.terminate();return;}
          if(d.type!=="session.updated")return;
          const session=d.session,t=session?.transport;
          if(session?.model!=="qwen-audio-4.0-realtime-preview"||session?.delegation?.type!=="client"||t?.type!=="rtc"||!sdp(t.sdp)){this.terminate();return;}
          clearTimeout(this.timer);this.rejectOffer=undefined;this.answered=JSON.stringify({type:d.type,session:{model:session.model,delegation:session.delegation}});
          resolve(t.sdp);return;
        }
        if(this.readyState===1&&d.type!=="session.output_audio.delta")this.emit("message",String(raw));
      });
      ws.once("error",()=>this.terminate());ws.once("close",()=>this.terminate());
    });
  }
  ready(){if(this.answered&&this.readyState===0){this.readyState=1;this.emit("message",this.answered);}}
  send(event:string){if(this.readyState===1&&this.control?.readyState===WebSocket.OPEN)this.control.send(event);}
  accept(_raw:unknown){/* Single source for transcript, tasks and receipts: control WS. */}
  disconnected(){this.terminate();}
  terminate(){if(this.readyState===3)return;this.readyState=3;clearTimeout(this.timer);this.rejectOffer?.();this.rejectOffer=undefined;
    this.control?.terminate();this.push(null);this.emit("close");}
}
