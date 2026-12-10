import type { DatabaseSync } from "node:sqlite";
import type { MintBotTopicDetails, MintBotTopicState } from "../../shared/mintbot";

export const mintBotTopicsSchema = `CREATE TABLE IF NOT EXISTS mintbot_topics (
  generation TEXT NOT NULL, id TEXT NOT NULL, title TEXT NOT NULL, created_at INTEGER NOT NULL,
  changes TEXT NOT NULL, PRIMARY KEY(generation,id)
);
CREATE TABLE IF NOT EXISTS mintbot_topic_refs (
  generation TEXT NOT NULL, topic_id TEXT NOT NULL, kind TEXT NOT NULL, ref TEXT NOT NULL,
  PRIMARY KEY(generation,topic_id,kind,ref)
);
CREATE INDEX IF NOT EXISTS mintbot_topic_ref_lookup ON mintbot_topic_refs(generation,kind,ref);`;

export type MintBotTopicReference = { kind: "request" | "message" | "task"; ref: string };
type TopicChange = {
  id: string;
  timestamp: number;
  title?: string;
  state?: MintBotTopicState;
  summary?: string;
  eventId?: string;
};
type TopicRow = { id: string; title: string; created_at: number; changes: string };

function visibleTopic(row: TopicRow, published: ReadonlySet<string>): MintBotTopicDetails {
  const topic: MintBotTopicDetails = {id:row.id,title:row.title,state:"running",summary:"",updatedAt:row.created_at,progress:[]};
  for (const change of JSON.parse(row.changes) as TopicChange[]) {
    if (change.eventId && !published.has(change.eventId)) continue;
    const title=change.title ?? topic.title;
    const state=change.state ?? topic.state;
    const summary=change.summary ?? topic.summary;
    if (title===topic.title && state===topic.state && summary===topic.summary) continue;
    if (summary && (summary!==topic.summary || state!==topic.state)) {
      topic.progress.push({id:change.id,text:summary,timestamp:change.timestamp});
    }
    Object.assign(topic,{title,state,summary,updatedAt:change.timestamp});
  }
  return topic;
}

/** Topic data belongs to the main conversation generation, alongside its inputs. */
export class MintBotTopics {
  constructor(private use: <T>(action: (db:DatabaseSync) => T) => T, private generation: string) {}

  private row(db:DatabaseSync,id:string) {
    return db.prepare("SELECT id,title,created_at,changes FROM mintbot_topics WHERE generation=? AND id=?")
      .get(this.generation,id) as TopicRow | undefined;
  }

  get(id:string,published:ReadonlySet<string>) {
    const row=this.use(db=>this.row(db,id));
    return row && visibleTopic(row,published);
  }

  list(published:ReadonlySet<string>) {
    return this.use(db=>(db.prepare("SELECT id,title,created_at,changes FROM mintbot_topics WHERE generation=?")
      .all(this.generation) as TopicRow[]).map(row=>visibleTopic(row,published)))
      .sort((a,b)=>b.updatedAt-a.updatedAt || a.id.localeCompare(b.id));
  }

  record(id:string,change:Omit<TopicChange,"timestamp">,references:readonly MintBotTopicReference[]) {
    this.use(db=>{
      db.exec("BEGIN");
      try {
        const row=this.row(db,id);
        const timestamp=Date.now();
        if (!row) {
          if (!change.title) throw new Error("请填写新主题的标题。");
          db.prepare("INSERT INTO mintbot_topics(generation,id,title,created_at,changes) VALUES(?,?,?,?,?)")
            .run(this.generation,id,change.title,timestamp,"[]");
        }
        const changes:TopicChange[]=row ? JSON.parse(row.changes) : [];
        if ((change.title!==undefined || change.state!==undefined || change.summary!==undefined) && !changes.some(item=>item.id===change.id)) {
          changes.push({...change,timestamp});
          db.prepare("UPDATE mintbot_topics SET changes=? WHERE generation=? AND id=?")
            .run(JSON.stringify(changes),this.generation,id);
        }
        const attach=db.prepare("INSERT OR IGNORE INTO mintbot_topic_refs(generation,topic_id,kind,ref) VALUES(?,?,?,?)");
        for (const {kind,ref} of references) attach.run(this.generation,id,kind,ref);
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    });
  }

  references(topicId:string): MintBotTopicReference[] {
    return this.use(db=>db.prepare(`SELECT kind,ref FROM mintbot_topic_refs WHERE generation=? AND topic_id=?
      UNION SELECT 'request',id FROM inputs WHERE generation=? AND reply_topic_id=? AND state!='cleared'`)
      .all(this.generation,topicId,this.generation,topicId) as MintBotTopicReference[]);
  }

  activityReferences() {
    return this.use(db=>db.prepare(`SELECT r.topic_id AS topicId,r.kind,r.ref FROM mintbot_topic_refs r
      JOIN mintbot_topics t ON t.generation=r.generation AND t.id=r.topic_id
      WHERE r.generation=? AND r.kind IN ('task','request')
      UNION SELECT i.reply_topic_id,'request',i.id FROM inputs i
      JOIN mintbot_topics t ON t.generation=i.generation AND t.id=i.reply_topic_id
      WHERE i.generation=? AND i.state!='cleared'`)
      .all(this.generation,this.generation) as (MintBotTopicReference & {topicId:string})[]);
  }

  forRequest(requestId:string) {
    return this.use(db=>{
      const explicit=db.prepare("SELECT reply_topic_id FROM inputs WHERE generation=? AND id=? AND state!='cleared'")
        .get(this.generation,requestId)?.reply_topic_id;
      if (typeof explicit==="string") return explicit;
      const rows=db.prepare("SELECT topic_id FROM mintbot_topic_refs WHERE generation=? AND kind='request' AND ref=? LIMIT 2")
        .all(this.generation,requestId);
      return rows.length===1 ? String(rows[0].topic_id) : undefined;
    });
  }

  forTasks(taskIds:readonly string[]) {
    if (!taskIds.length) return [];
    return this.use(db=>db.prepare(`SELECT DISTINCT topic_id FROM mintbot_topic_refs WHERE generation=? AND kind='task'
      AND ref IN (${taskIds.map(()=>"?").join(",")})`).all(this.generation,...taskIds).map(row=>String(row.topic_id)));
  }
}
