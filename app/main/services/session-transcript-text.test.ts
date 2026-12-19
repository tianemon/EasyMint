import {expect,it} from "vitest";
import type {SessionEntry} from "@earendil-works/pi-coding-agent";
import {journalTranscriptTurns,sessionTranscriptText} from "./session-transcript-text";
import {runEntries} from "./mintbot-task-chat";

it("shows actual output only from the selected execution, including a run with a progress note but no final",()=>{
  const marker=(data:string)=>({type:"custom",customType:"mintbot-run",data});
  const msg=(role:string,body:object)=>({type:"message",message:{role,...body}});
  const entries=[
    marker("other"),msg("assistant",{content:[{type:"text",text:" unrelated"}],stopReason:"stop"}),
    marker("current"),msg("user",{content:" request "}),
    msg("assistant",{content:[{type:"text",text:"progress\n{\"part\":1}"},{type:"thinking",thinking:"private reasoning"},
      {type:"toolCall",id:"associated",name:"web_search",arguments:{command:"private arguments"}}],stopReason:"toolUse"}),
    msg("toolResult",{toolCallId:"associated",toolName:"web_search",content:[{type:"text",text:"result\n{\"ok\":true}"}],details:{presentation:{kind:"web_search"},private:"never serialize"}}),
    msg("assistant",{content:[{type:"toolCall",id:"private-read",name:"device_exec",arguments:{path:"private-file"}}],stopReason:"toolUse"}),
    msg("toolResult",{toolCallId:"private-read",toolName:"device_exec",content:[{type:"text",text:"WITHDRAWN_FILE"}]}),
    msg("toolResult",{toolCallId:"unrelated",content:[{type:"text",text:"unassociated output"}]}),
    msg("assistant",{content:[{type:"text",text:"HIDDEN_PARENT_PROGRESS"},{type:"toolCall",id:"report",name:"report_to_parent",arguments:{}}],stopReason:"toolUse"}),
    msg("assistant",{content:[{type:"text",text:"HIDDEN_ABORTED_DRAFT"}],stopReason:"aborted"}),
    marker("later"),msg("assistant",{content:[{type:"text",text:" later"}],stopReason:"stop"}),
  ] as unknown as SessionEntry[];
  const selected=runEntries(entries,"mintbot-run","current");
  const current=sessionTranscriptText("test",journalTranscriptTurns(selected,true),1,1,0,9000);
  expect(current.plainText).toContain("用户：\n request ");
  expect(current.plainText).toContain('progress\n{"part":1}');
  expect(current.plainText).toContain('result\n{"ok":true}');
  expect(current.plainText).not.toMatch(/private|associated| unrelated| later|WITHDRAWN_FILE|HIDDEN_/);
  expect(journalTranscriptTurns(selected,false)[0]?.messages.map(m=>m.role)).toEqual(["user","assistant"]);
  expect(runEntries(entries,"mintbot-run","missing")).toEqual([]);
  const finished=[...selected,msg("assistant",{content:[{type:"text",text:"done"}],stopReason:"stop"}) as unknown as SessionEntry];
  expect(journalTranscriptTurns(finished,true)[0]?.messages.at(-1)).toEqual({role:"assistant",text:"done"});
});

it("pins continuation to the selected scope and exact redacted text",()=>{
  const text="x".repeat(190)+"🌙"+"y".repeat(100);
  const whole=sessionTranscriptText("test",[{messages:[{role:"assistant",text}]}],1,1,0,9000,"scope");
  const first=sessionTranscriptText("test",[{messages:[{role:"assistant",text}]}],1,1,0,200,"scope");
  const next=sessionTranscriptText("test",[{messages:[{role:"assistant",text}]}],1,1,first.nextCharOffset!,200,"scope",first.pageRef);
  const body=(value:string)=>value.slice(value.indexOf("\n\n")+2);
  expect(body(first.plainText)+body(next.plainText)).toBe(body(whole.plainText));
  expect(()=>sessionTranscriptText("test",[{messages:[{role:"assistant",text:text+"changed"}]}],1,1,first.nextCharOffset!,200,"scope",first.pageRef)).toThrow("分页");
  expect(()=>sessionTranscriptText("test",[{messages:[{role:"assistant",text}]}],1,1,first.nextCharOffset!,200,"other scope",first.pageRef)).toThrow("分页");
});
