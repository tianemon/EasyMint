import { expect, it, vi } from "vitest";
import { MintBotMainQueue, observedRead, verifiesRead } from "./mintbot-main-turn";
import { projectSessionReadCondition } from "./project-session-read";

it("serializes event and user turns, and resumes from a wakeup received during a turn", async () => {
  const calls:string[]=[];
  let release!:()=>void;
  const gate=new Promise<void>(resolve=>{release=resolve;});
  const jobs=[async()=>{calls.push("event");await gate;calls.push("settled");},async()=>{calls.push("user");}];
  const errors=vi.fn();
  const queue=new MintBotMainQueue(()=>true,()=>jobs.shift(),errors);
  queue.wake();queue.wake();
  await vi.waitFor(()=>expect(calls).toEqual(["event"]));
  queue.wake();expect(queue.busy).toBe(true);
  release();
  await vi.waitFor(()=>expect(calls).toEqual(["event","settled","user"]));
  await queue.settled();
  expect(errors).not.toHaveBeenCalled();
});

it("binds a post-execution check to a host-observed operation and project, independently of pagination",()=>{
  const read=observedRead("r1","project_session_read",{action:"list_sessions",project:"B",limit:10},["project-b"])!;
  expect(read).toMatchObject({baselineCallId:"r1",tool:"project_session_read",action:"list_sessions",projectId:"project-b"});
  expect(verifiesRead(read,observedRead("r2","project_session_read",{action:"list_sessions",limit:20},["project-b"]))).toBe(true);
  expect(verifiesRead(read,observedRead("r3","project_session_read",{action:"list_projects"},[]))).toBe(false);
  expect(verifiesRead(read,observedRead("r4","project_session_read",{action:"list_sessions"},["project-a"]))).toBe(false);
});

it("checks the search wording, actual date and selected turn for a supported history observation",()=>{
  const day=new Date(2026,11,3,17), project=["project-b"];
  const query=(call:string,action:string,args:Record<string,unknown>) => observedRead(call,"project_session_read",{
    action,...projectSessionReadCondition({action,...args},day),
  },project);
  const search=query("1","search_turns",{query:"CSV",day:"yesterday"})!;
  expect(verifiesRead(search,query("2","search_turns",{query:"csv",day:"2026-12-02",limit:30}))).toBe(true);
  expect(verifiesRead(search,query("3","search_turns",{query:"PDF",day:"2026-12-02"}))).toBe(false);
  expect(verifiesRead(search,query("4","search_turns",{query:"CSV",day:"today"}))).toBe(false);
  const read=query("5","read_turns",{sessionId:"session-b",turnRef:"A",evidence:true})!;
  expect(verifiesRead(read,query("6","read_turns",{sessionId:"session-b",turnRef:"Z",evidence:true}))).toBe(false);
  expect(verifiesRead(read,query("7","read_turns",{sessionId:"session-b",turnRef:"A"}))).toBe(false);
  expect(verifiesRead(read,query("8","read_turns",{sessionId:"session-b",turnRef:"A",charOffset:400,evidence:true}))).toBe(true);
});
