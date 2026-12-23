import {it,expect,vi} from "vitest";
import {miboTodoTool} from "../mibo-todo-tool";
import {createUserTodoTool} from "./user-todo-tool";

vi.mock("../pi-sdk",()=>({getDefineToolFn:async()=>(definition:unknown)=>definition}));
vi.mock("../ipc-broadcast",()=>({broadcast:vi.fn()}));
vi.mock("../todo-service",()=>({listTodos:()=>({ok:true,data:{todos:[
  {id:1,title:"校对",note:"PDF",status:"open"},
  {id:2,title:"确认报价",status:"done"},
]}})}));

it("filters project todos by title or note without paging",async()=>{
  const tool=await createUserTodoTool("/fixture");
  const list=async(query?:string)=>JSON.stringify((await tool.execute("list",{action:"list",query},undefined,undefined,{} as never)).content);
  expect(await list()).toContain("确认报价");
  expect(await list("pdf")).toContain("校对");
  expect(await list("报价")).not.toContain("校对");
  expect(await list("unknown")).toContain("没有匹配");
});

it("filters the entire MiBo todo list by state and literal text",async()=>{
  const rows=Array.from({length:70},(_,i)=>({id:String(i),revision:1,createdAt:i,updatedAt:i,completed:i===69,text:"PDF "+i}));
  const tool=miboTodoTool({list:()=>rows,mutate:vi.fn()},vi.fn(),vi.fn());
  const list=async(input:object)=>{
    const result=await tool.execute("list",{action:"list",...input},undefined,undefined,{} as never);
    return JSON.parse((result.content[0] as {text:string}).text);
  };
  expect((await list({})).items).toHaveLength(69);
  expect((await list({state:"all"})).items).toEqual(rows);
  expect((await list({query:"pdf 69"})).items).toEqual([]);
  expect((await list({query:"pdf 69",state:"completed"})).items).toEqual([rows[69]]);
  expect(tool.parameters).toHaveProperty("properties.query");
  expect(tool.parameters).not.toHaveProperty("properties.offset");
});
