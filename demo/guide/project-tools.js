// The page uses the actual desktop renderer. Only receipts and IPC are simulated.
export function projectTools(root, enabled, sessionId) {
  const listeners = new Set();
  const notify = () => listeners.forEach((fn) => fn(root));
  const id = "fa7a15e0-5a2a-4fb0-b154-2e684d53c832";
  const entry = {
    id: "workspace-lines",
    title: "清单整理",
    revision: 1,
    version: "1.0.0",
    digest: "demo",
    installId: "demo",
    enabled: true,
    builtin: false,
    mode: "deferred",
    versions: [],
    components: [],
    skills: [],
    placements: [{ slot: "em.project", command: "open", title: "清单整理", icon: "ListChecks", view: "main" }],
    tools: [
      {
        name: "ext_workspace_lines_unique",
        title: "按行去重",
        description: "按行去重，保留首次出现的顺序",
        enabled: true,
        effective: "deferred",
        mode: "inherit",
      },
    ],
  };
  const ref = { uiId: id, revision: 1, state: "stored", fallback: "选择需要 Mint 复核的文件" };
  const card = {
    ...ref,
    values: {},
    version: 0,
    root: {
      type: "column",
      title: "选择要复核的文件",
      children: [
        {
          type: "checklist",
          id: "files",
          groupBy: "folder",
          dataRef: "changes/menu-preview",
          items: [
            { id: "menu.html", label: "menu.html", detail: "+24   −6" },
            { id: "styles.css", label: "styles.css", detail: "+42   −12" },
            { id: "prices.json", label: "prices.json", detail: "+3   −1" },
          ],
        },
        { type: "input", id: "comment", placeholder: "补充要求" },
        { type: "button", title: "交给 Mint 复核", action: "submit", fields: ["files", "comment"] },
      ],
    },
  };
  let pins = [];
  return {
    ref,
    changed(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    async request(_, q) {
      if (q.action === "directory") {
        const tools=enabled&&!q.compact?[{name:"read",label:"read",description:"读取文件",source:"EasyMint",active:true,mode:"direct"}]:[];
        return structuredClone({entries:enabled?[entry]:[],tools,pins});
      }
      if (!enabled) throw Error("Offline demo");
      if (q.action === "admin" && q.request.action === "configure") {
        const { name, mode, enabled: active } = q.request;
        const item = name ? entry.tools[0] : entry;
        if (mode) item.mode = mode;
        if (active !== undefined) item.enabled = active;
        entry.tools[0].effective = entry.tools[0].mode === "inherit" ? entry.mode : entry.tools[0].mode;
        entry.revision++;
        notify();
        return {};
      }
      if (q.action === "pin") {
        card.pinned = !!q.title;
        pins = q.title ? [{ id, revision: 1, title: q.title, sessionId }] : [];
        notify();
      }
      if (q.action === "select") {
        card.values = q.values;
        card.version++;
      }
      if (q.action === "page") return { url: "./plugin-list-kit.html" };
      if (q.action === "invoke") {
        const lines = q.input.text.split(/\r?\n/).filter(Boolean);
        const unique = [...new Set(lines)];
        return q.operation === "unique"
          ? { text: unique.join("\n"), removed: lines.length - unique.length }
          : lines.length;
      }
      return structuredClone(card);
    },
  };
}
