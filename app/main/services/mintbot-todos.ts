import {randomUUID} from "node:crypto";
import {mkdirSync} from "node:fs";
import path from "node:path";
import {DatabaseSync} from "node:sqlite";
import {mintBotTodoChangeSchema,type MintBotTodo,type MintBotTodoChange} from "../../shared/mintbot-todo";

const capacity=512;
function todo(row:Record<string,unknown>):MintBotTodo{
  return {id:String(row.id),text:String(row.text),completed:!!row.completed,revision:Number(row.revision),
    createdAt:Number(row.created_at),updatedAt:Number(row.updated_at)};
}
/** This is the host owner's private list, not a conversation/generation artifact. */
export class MintBotTodos {
  constructor(private readonly directory:string){}
  private use<T>(f:(db:DatabaseSync)=>T):T{
    mkdirSync(this.directory,{recursive:true,mode:0o700});
    const db=new DatabaseSync(path.join(this.directory,"personal-todos.sqlite"));
    try{
      db.exec("PRAGMA busy_timeout=3000; CREATE TABLE IF NOT EXISTS todos(id TEXT PRIMARY KEY,text TEXT NOT NULL,completed INTEGER NOT NULL,revision INTEGER NOT NULL,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL) STRICT;");
      return f(db);
    }finally{db.close();}
  }
  list():MintBotTodo[]{return this.use(db=>db.prepare("SELECT * FROM todos ORDER BY completed,created_at DESC,rowid DESC LIMIT ?").all(capacity).map(todo));}
  mutate(input:MintBotTodoChange):MintBotTodo|null{
    const change=mintBotTodoChangeSchema.parse(input);
    return this.use(db=>{
      db.exec("BEGIN IMMEDIATE");
      try{
        let result:MintBotTodo|null;
        if(change.action==="create"){
          if(Number(db.prepare("SELECT COUNT(*) AS n FROM todos").get()!.n)>=capacity)throw new Error("待办列表已满，请先移除不再需要的条目。");
          const now=Date.now(), id=randomUUID();
          result=todo(db.prepare("INSERT INTO todos VALUES(?,?,0,1,?,?) RETURNING *").get(id,change.text,now,now)!);
        }else{
          const row=db.prepare("SELECT * FROM todos WHERE id=?").get(change.id);
          if(!row)throw new Error("该待办已移除或不属于当前主机。");
          const current=todo(row);
          if(current.revision!==change.revision)throw new Error("该待办已被修改，请刷新后再试。");
          if(change.action==="remove"){
            db.prepare("DELETE FROM todos WHERE id=?").run(change.id); result=null;
          }else{
            const text=change.text??current.text, completed=change.completed??current.completed;
            result=text===current.text&&completed===current.completed?current:
              todo(db.prepare("UPDATE todos SET text=?,completed=?,updated_at=?,revision=revision+1 WHERE id=? RETURNING *")
                .get(text,Number(completed),Date.now(),change.id)!);
          }
        }
        db.exec("COMMIT"); return result;
      }catch(error){db.exec("ROLLBACK");throw error;}
    });
  }
}
