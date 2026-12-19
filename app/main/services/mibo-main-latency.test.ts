import { createServer } from "node:http";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { Agent } from "@earendil-works/pi-agent-core";
import { stream } from "@earendil-works/pi-ai/api/openai-completions";
import { DEEPSEEK_MODELS } from "@earendil-works/pi-ai/providers/deepseek.models";
import { expect,it } from "vitest";
import { attachMainLatency } from "./mibo-main-latency";
import type { AgentSession } from "./pi-sdk";
it("times a real Pi turn against a delayed loopback SSE provider, not a synthetic assistant start",async()=>{
  const server=createServer(async(_req,res)=>{
    await delay(15);
    res.writeHead(200,{"content-type":"text/event-stream"});res.flushHeaders();
    await delay(20);
    const chunk=(data:unknown)=>res.write("data: "+JSON.stringify(data)+"\n\n");
    chunk({choices:[{index:0,delta:{role:"assistant",content:""}}]});
    await delay(15);
    chunk({choices:[{index:0,delta:{content:"fixture"}}]});
    chunk({choices:[{index:0,delta:{},finish_reason:"stop"}],usage:{prompt_tokens:37,completion_tokens:5,prompt_cache_hit_tokens:7}});
    res.end("data: [DONE]\n\n");
  });
  server.listen(0,"127.0.0.1");await once(server,"listening");
  try{
    const port=(server.address() as {port:number}).port;
    const model={...DEEPSEEK_MODELS["deepseek-flash"],baseUrl:"http://127.0.0.1:"+port};
    const agent=new Agent({initialState:{model},streamFn:(_model,ctx,opts)=>stream(model,ctx,{...opts,apiKey:"dummy",maxRetries:0})});
    const rows:{stage:string;ms:number;meta:unknown}[]=[];
    const original=agent.streamFunction;
    const off=attachMainLatency({agent,subscribe:agent.subscribe.bind(agent)} as unknown as AgentSession,()=>"turn",(_id,stage,meta)=>rows.push({stage,meta,ms:performance.now()}));
    await agent.prompt("fixture");
    off();expect(agent.streamFunction).toBe(original);
    const stages=rows.map(r=>r.stage);
    expect(stages).toEqual(["provider_adapter_start","payload_ready","http_request_created","http_send_headers","http_headers_received","provider_response_headers","first_content_delta","first_text_delta","model_stream_complete"]);
    expect(rows[7]!.ms-rows[4]!.ms).toBeGreaterThanOrEqual(20);
    expect(rows.at(-1)?.meta).toMatchObject({input:30,cacheRead:7,output:5});
  }finally{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}
});
