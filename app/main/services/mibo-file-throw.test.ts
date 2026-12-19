import {randomUUID} from "node:crypto";
import {EventEmitter} from "node:events";
import {WebSocket} from "ws";
import {afterEach,expect,it,vi} from "vitest";
import {ThrowSubscribers,throwSignal} from "./mibo-file-throw";

class Receiver extends EventEmitter{
  readyState:number=WebSocket.OPEN;
  bufferedAmount=0;
  send=vi.fn();
  subscribe(generation:string){
    const subscriptionId=randomUUID();
    this.control({active:true,generation,subscriptionId});
    return subscriptionId;
  }
  control(value:unknown){
    this.emit("message",Buffer.from(JSON.stringify({channel:"mintbot:pet-throw-subscribe",value})),false);
  }
}
const generation=randomUUID(),sender=randomUUID();
const signal=()=>({generation,id:randomUUID(),instanceId:randomUUID(),fileId:randomUUID(),messageRef:generation+":pi/a"});
const watch=(bus:ThrowSubscribers,socket:Receiver,id:string=randomUUID())=>bus.watch(socket as unknown as WebSocket,id);
afterEach(()=>vi.useRealTimers());
it("requires a unique live subscription, never a broad fan-out; avoids filename, bytes and cursor",async()=>{
  vi.useFakeTimers();
  const bus=new ThrowSubscribers();
  const a=new Receiver(),b=new Receiver(),old=new Receiver();
  watch(bus,a);watch(bus,b);watch(bus,old);
  const verify=vi.fn(async()=>true);
  const attempt=(s=signal())=>{vi.advanceTimersByTime(2000);return bus.relay(sender,s,()=>true,verify);};
  a.subscribe(randomUUID());
  expect(await attempt()).toBe("none");
  const subscriptionId=a.subscribe(generation);
  b.subscribe(generation);
  expect(await attempt()).toBe("multiple");
  expect(verify).not.toHaveBeenCalled();
  b.control({active:false});
  const s=signal();
  expect(await attempt(s)).toBe("queued");
  expect(await attempt(s)).toBe("duplicate");
  expect(a.send).toHaveBeenCalledOnce();
  expect(JSON.parse(a.send.mock.calls[0][0])).toEqual({channel:"mintbot:pet-throw",value:{
    id:s.id,fileId:s.fileId,instanceId:s.instanceId,generation:s.generation,subscriptionId}});
  expect(old.send).not.toHaveBeenCalled();expect(b.send).not.toHaveBeenCalled();
  expect(()=>throwSignal.parse({...s,name:"not-allowed",bytes:1})).toThrow();
});
it("drops stale, revoked, delayed, backpressured and re-subscribed targets without a replay",async()=>{
  vi.useFakeTimers();
  const bus=new ThrowSubscribers(),phone=new Receiver();
  watch(bus,phone);
  const verify=async(action:()=>boolean)=>{
    vi.advanceTimersByTime(2000);phone.subscribe(generation);
    return bus.relay(sender,signal(),()=>true,async()=>action());
  };
  expect(await verify(()=>false)).toBe("unavailable");
  expect(await verify(()=>{phone.subscribe(generation);return true;})).toBe("unavailable");
  expect(await verify(()=>{vi.advanceTimersByTime(3100);return true;})).toBe("unavailable");
  expect(await verify(()=>{phone.bufferedAmount=99999;return true;})).toBe("unavailable");
  expect(await verify(()=>{phone.emit("close");return true;})).toBe("unavailable");
  expect(phone.send).not.toHaveBeenCalled();
});
