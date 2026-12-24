// Transport-only fixture for the desktop tour and the Android stage.
export function paperSample(changed, post, extensions) {
  let ordinal = 0;
  const key = () => "1e1e8b0d-121e-4368-8ed0-" + String(++ordinal).padStart(12, "0");
  const library = key(),
    revisions = [],
    jobs = new Map(),
    files = new Map();
  let agent = false,
    settingsRev = 0;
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
  const candidate = (a) => ({
    mark: a,
    layers: [
      { id: key(), kind: "sun", x: 50, y: 40, w: 900, h: 900, ink: "#975132", color: "#ffcf69", accent: "#ef905d" },
    ],
  });
  const job = key();
  jobs.set(job, { id: job, page, created: Date.now(), status: "ready", kind: "draw", proofs: [candidate(mark)] });
  return (input) => {
    switch (input.action) {
      case "hello":
        return { library, cursor: revisions.length, extensions: extensions && { ...extensions }, agent, settingsRev };
      case "pull":
        return {
          entries: revisions.slice(input.since),
          next: revisions.length,
          until: revisions.length,
          more: false,
        };
      case "preferences":
        agent = input.agent;
        return { library, cursor: revisions.length, extensions: extensions && { ...extensions }, agent, settingsRev: ++settingsRev };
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
