import {memoryPassages} from "../../../shared/memory-passages";


// Retrieval only. No prompt classification, network, embeddings or retained user index.
function terms(text:string){
  const set=new Set<string>();
  for(const hit of text.normalize("NFKC").toLowerCase().matchAll(/[\p{Script=Han}]+|[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}\p{N}_]+/gu)){
    const word=hit[0];
    if(!/\p{Script=Han}/u.test(word)){
      if(word.length>=2)set.add(word);
    }else{
      for(let i=0;i<word.length-1;i++)set.add(word.slice(i,i+2));
    }
  }
  return set;
}
export function relevantNotes(sources:{title:string;body:string}[],query:string,limit:number,topic=""){
  const primary=terms(query.slice(0,2048)+" "+query.slice(-512));
  const secondary=terms(topic.slice(0,384));
  const candidates=sources.flatMap(source=>memoryPassages(source.body).filter(note=>note.text.length<=limit*2&&note.title.length<=limit*2).map(note=>({
    source:source.title,...note,
    matches:[...terms(note.title+" "+note.text)].filter(term=>primary.has(term)||secondary.has(term)),
  })));
  const counts=new Map<string,number>();
  for(const row of candidates)for(const term of row.matches)counts.set(term,(counts.get(term)??0)+1);
  const ranked=candidates.map(row=>{
    const score=row.matches.reduce((sum,key)=>sum+(primary.has(key)?1:0.45)/Math.sqrt(counts.get(key)!),0);
    return {...row,score};
  }).filter(row=>row.score>0).sort((a,b)=>b.score-a.score);
  const used=new Set<string>();
  const selected:string[]=[];
  let remaining=limit;
  for(const row of ranked){
    if(used.has(row.text))continue;
    const piece=["## "+row.source+(row.title?" · "+row.title:""),row.text].join("\n");
    const cost=Math.ceil(Buffer.byteLength(piece+"\n\n")/2);
    if(cost>remaining)continue;
    selected.push(piece);remaining-=cost;used.add(row.text);
    if(selected.length===6)break;
  }
  return selected.join("\n\n");
}
