// Transport-only fixture for the desktop tour and the Android stage.
export function paperSample(changed, post, extensions, cover) {
  let ordinal = 0;
  const key = () => "1e1e8b0d-121e-4368-8ed0-" + String(++ordinal).padStart(12, "0");
  const library = key(),
    revisions = [],
    jobs = new Map(),
    files = new Map();
  const write = (id, doc, rev) => {
    const now = Date.now();
    const row = { id, doc, rev, seq: revisions.length + 1, created: now, modified: now, by: "user" };
    revisions.push(row);
    return row;
  };
  const paragraph = (text) => ({ type: "paragraph", attrs: { id: key() }, content: [{ type: "text", text }] });
  const item = (text, checked) => ({ type: "taskItem", attrs: { id: key(), checked }, content: [paragraph(text)] });
  write(
    key(),
    {
      kind: "note",
      title: "周末采购清单",
      tags: ["面包摊"],
      body: {
        type: "doc",
        content: [
          paragraph("周六出摊前，记得留一份柑橘吐司给隔壁的阿姨。"),
          {
            type: "taskList",
            content: [
              item("去果摊挑一袋小橘子", true),
              item("带两罐蜂蜜", false),
              item("核对纸袋和明信片的数量", false),
            ],
          },
          paragraph("收摊后把今天的照片贴到手账里。"),
        ],
      },
    },
    1,
  );
  if (cover) {
    const data=cover.split(",")[1];
    const asset={id:key(),name:"柑橘.png",mime:"image/png",size:atob(data).length};
    files.set(asset.id+"/0",{asset,data});
    const note=revisions[0].doc;
    note.pinned=true;
    note.body.content.push({type:"image",attrs:{assetId:asset.id,name:asset.name,size:asset.size,mime:asset.mime}});
    for(const [title,tag,body] of [
      ["沿海公路，冬天的风","旅行","灯塔亮起之前，风把云吹得很远。沿着海岸慢慢走，等傍晚的船。"],
      ["每周例会","工作","试吃的反馈整理好了，周五前调整一下菜单。"],
      ["冬日橘子茶","生活","两颗小橘子，一勺蜂蜜。洗净橘皮，和红茶一起泡三分钟。"],
      ["一条散步的小路","随想","河沿在北，旧书店后面有一条铺满榆叶的小路。"]
    ]){
      const row=write(key(),{kind:"note",title,tags:[tag],body:{type:"doc",content:[paragraph(body)]}},1);
      row.modified-=revisions.length*86400000;
    }
  }
  const book = key(),
    page = key(),
    mark = { id: key(), message: "这里贴一颗笑眯眯的小太阳", x: 615, y: 105, w: 190, h: 190 };
  write(book, { kind: "book", title: "小摊日记", color: "#668172", cover: page }, 1);
  write(
    page,
    {
      kind: "sheet",
      title: "冬日阳光",
      date: "2026-12-24",
      book,
      order: 0,
      paper: "cloth",
      color: "#fff2d7",
      width: 900,
      height: 1200,
      layers: [
        {
          id: key(),
          kind: "text",
          x: 135,
          y: 120,
          w: 440,
          h: 100,
          size: 32,
          ink: "#885233",
          text: "12.24   晴   /   周四",
        },
        { id: key(), kind: "text", x: 135, y: 205, w: 470, h: 180, size: 62, ink: "#783c26", text: "把阳光带回家" },
        {
          id: key(),
          kind: "text",
          x: 133,
          y: 371,
          w: 640,
          h: 350,
          size: 36,
          ink: "#564737",
          text: "下午四点，最后一炉吐司出炉。\n窗边落下金灿灿的一小块阳光。\n有人买了一份，走出两步，\n又折回来带走了一份。",
        },
        {
          id: key(),
          kind: "flower",
          x: 634,
          y: 570,
          w: 151,
          h: 151,
          angle: 11,
          color: "#ee9578",
          ink: "#925139",
          accent: "#f8cc61",
        },
        {
          id: key(),
          kind: "memo",
          x: 402,
          y: 778,
          w: 370,
          h: 245,
          angle: 7,
          color: "#f2d699",
          accent: "#cf8467",
          ink: "#69382a",
          size: 34,
          text: "明天再多做两份\n蜂蜜柑橘吐司",
        },
        { id: key(), kind: "mibo", x: 118, y: 730, w: 248, h: 248, text: "maid", angle: -6 },
      ],
      annotations: [mark],
      applied: [],
    },
    1,
  );
  if(cover){
    const current=revisions.at(-1);
    for(const [order,title,paper,color,kind] of [[1,"橘子茶","dots","#fff2dc","leaf"],[2,"晚风","plain","#cce3e8","moon"]]){
      const later=write(key(),{...current.doc,title,order,paper,color,
        annotations:[],layers:[
          {id:key(),kind:"text",text:title,x:115,y:130,w:680,h:116,size:84,ink:"#235052"},
          {id:key(),kind,x:254,y:380,w:388,h:388,color:kind==="leaf"?"#729354":"#ffcb64",ink:"#34545c",weight:5},
        ]
      },1);
      later.modified=current.modified-order*86400000;
    }
  }
  const candidate = (a) => ({
    mark: a,
    layers: [
      { id: key(), kind: "sun", x: 50, y: 40, w: 900, h: 900, ink: "#975132", color: "#ffcf69", accent: "#ef905d" },
    ],
  });
  const job = key();
  jobs.set(job, { id: job, page, created: Date.now(), status: "ready", kind: "draw", proofs: [candidate(mark)] });
  const folders = new Map([["文档",null],["文档/杭州行程单.txt",new TextEncoder().encode("周六上午到西湖，下午去博物馆。")],["报表",null]]);
  const bin = new Map(), pending = new Map();
  function libraryRequest(q){
    const p=q.path||"";
    const row=([path,data])=>({path,name:path.split("/").at(-1),size:data?.length||0,kind:data===null?"folder":/\.(png|jpg|gif)$/i.test(path)?"image":"document",modified:Date.now(),version:"1"});
    if(q.method==="empty-trash"){for(const id of q.ids)bin.delete(id);return {removed:q.ids.length}}
    if(q.method==="list"){
      const prefix=p?p+"/":"";
      const rows=(q.trash?[...bin].map(([trashId,entries])=>({...row(entries[0]),trashId})):
        [...folders].filter(([k])=>k.startsWith(prefix)&&(q.recursive||!k.slice(prefix.length).includes("/"))).map(row))
        .filter(r=>(!q.kind||q.kind===r.kind)&&r.name.toLowerCase().includes(q.query.toLowerCase()))
        .sort((a,b)=>q.sort==="name"?a.name.localeCompare(b.name):b[q.sort]-a[q.sort]);
      return {rows,total:rows.length};
    }
    if(q.method==="read")return {data:btoa(Array.from(folders.get(p).slice(q.offset,q.offset+393216),b=>String.fromCharCode(b)).join(""))};
    const to=q.to||p;
    if(q.method!=="delete"&&folders.has(to))throw Error("目标已存在");
    if(q.method==="mkdir")folders.set(p,null);
    if(q.method==="upload"){
      const bytes=pending.get(q.id)||new Uint8Array(q.size);
      const part=Uint8Array.from(atob(q.data),c=>c.charCodeAt(0));
      bytes.set(part,q.offset);
      if(q.offset+part.length===q.size){folders.set(p,bytes);pending.delete(q.id)}
      else pending.set(q.id,bytes);
    }
    if(q.method==="delete"||q.method==="move"){
      const entries=[...folders].filter(([k])=>k===p||k.startsWith(p+"/"));
      for(const [k,v] of entries){folders.delete(k);if(q.method==="move")folders.set(to+k.slice(p.length),v)}
      if(q.method==="delete")bin.set(key(),entries);
    }
    if(q.method==="restore"){
      const entries=bin.get(q.trashId);
      for(const [k,v] of entries)folders.set(to+k.slice(entries[0][0].length),v);
      bin.delete(q.trashId)
    }
    return {ok:true}
  }
  const day = new Date().toLocaleDateString("sv-SE");
  const ledger = [
    {date:day, kind:"expense", amount:"128.00",category:"交通",note:"杭州车票"},
    {date:day, kind:"expense", amount:"68.00",category:"餐饮",note:"午饭"},
    {date:day, kind:"expense", amount:"32.00",category:"交通",note:"打车"},
  ].map(row=>({...row,id:key(),currency:"CNY",revision:1,voided:false}));
  const timed = [];
  return (input) => {
    switch (input.action) {
      case "schedule-list": return {enabled:true,generation:"demo",tasks:timed};
      case "schedule-reminder": {
        const record={id:key(),title:input.text,revision:1,state:"active",kind:"reminder",nextAt:null,schedule:input.timing};
        timed.push(record);
        return record;
      }
      case "schedule-state": {
        const plan=timed.find(row=>row.id===input.id);
        plan.state=({pause:"paused",resume:"active",end:"ended"})[input.change];
        plan.revision++;
        return plan;
      }
      case "empty-trash": {
        for(const {id,rev} of input.entries) write(id,{kind:input.section==="notes"?"folder":"book",title:"",purged:true,trashed:true},rev+1);
        changed();
        return input.entries.length;
      }
      case "library": return libraryRequest(input.input);
      case "ledger": {
        const q=input.input;
        if(input.method==="query") return {rows:ledger.filter(row=>row.date>=q.from && row.date<q.until && row.voided===(q.status==="void"))};
        if(input.method==="summary") {
          const groups=new Map();
          for(const row of ledger){
            if(row.voided||row.date<q.from||row.date>=q.until)continue;
            const group=row.date.slice(0,7),id=group+row.currency;
            const item=groups.get(id)??{group,currency:row.currency,net:"0.00"};
            const sign=row.kind==="expense"?1:row.kind==="refund"?-1:0;
            item.net=(Number(item.net)+sign*Number(row.amount)).toFixed(2);
            groups.set(id,item);
          }
          return {groups:Array.from(groups.values())};
        }
        for(const entry of q.entries??[]) {
          if(!(Number(entry.amount)>0))throw Error("请输入有效金额");
          ledger.unshift({...entry,id:key(),revision:1,voided:false});
        }
        for(const target of q.changes??q.targets??[]){
          const row=ledger.find(r=>r.id===target.id);
          Object.assign(row,target.patch??{voided:input.method==="void"}); row.revision++;
        }
        return {ok:true};
      }
      case "hello":
        return { library, cursor: revisions.length, noteStationery: true, emptyTrash: true, extensions: extensions && { ...extensions } };
      case "pull":
        return {
          entries: revisions.slice(input.since),
          next: revisions.length,
          until: revisions.length,
          more: false,
        };
      case "save": {
        const { id, base, doc } = input.edit;
        const entry = write(id, doc, base + 1);
        changed();
        return { ok: true, entry };
      }
      case "previous":
        return [...revisions].reverse().find((r) => r.id === input.id && r.rev < input.rev) ?? null;
      case "asset-put":
        files.set(input.asset.id + "/" + input.offset, input);
        return { received: input.asset.size };
      case "asset-get":
        return files.get(input.id + "/" + input.offset);
      case "jobs":
        return [...jobs.values()].filter((j) => j.page === input.page).reverse();
      case "deliveries":
        return { files: [], hasOlder: false };
      case "submit": {
        const { id, page, data } = input.request;
        const result = { id, page, kind: data.kind, status: "sent", created: Date.now() };
        if (data.kind === "draw") {
          result.proofs = data.marks.map(candidate);
          result.status = "ready";
        } else if (data.kind === "message") post(data.text);
        else
          result.plan = {
            id: key(),
            text: data.text,
            revision: 1,
            state: "active",
            timing: data.timing,
            nextAt: Date.now() + 3600000,
          };
        jobs.set(id, result);
        changed();
        return result;
      }
      case "plan": {
        const record = jobs.get(input.id);
        record.plan.revision++;
        if (input.timing) record.plan.timing = input.timing;
        record.plan.state = input.change === "end" ? "ended" : input.change === "pause" ? "paused" : "active";
        changed();
        return record;
      }
      default:
        throw Error("演示不支持该操作");
    }
  };
}
