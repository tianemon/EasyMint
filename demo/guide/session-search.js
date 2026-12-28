// Use the complete renderer and its own search rules. Historical releases
// without a search entry can still load other demo scenes.
const [search] = Object.values(import.meta.glob("../app/shared/session-search.ts", { eager: true }));
export function searchSessions(sessions, messages, query) {
  const hits = [];
  if (query.trim() && search) {
    const pattern = search.sessionSearchPattern(query);
    for (const session of sessions) {
      if (!session.archivedAt)
        hits.push(...search.matchSession(session, search.searchableEntries(messages(session.sessionId)), pattern));
    }
  }
  return { hits, unavailable: 0 };
}

export function searchExample(sessions, conv, demo) {
  const byId = new Map();
  function add(id, title, lines) {
    const updatedAt = sessions[0].updatedAt - sessions.length * 86400000;
    sessions.push({ ...sessions[0], sessionId: id, title, updatedAt });
    byId.set(id, conv(lines));
  }
  byId.set(sessions[0].sessionId, conv([demo.prompt, demo.answer, demo.request, demo.result]));
  add("prep", "市集备货清单", [
    "周六出摊要准备哪些东西？",
    "折叠桌、菜单、价签和纸袋。记得带桌布和夹子。",
    "海盐卷先做两盘，一盘十二个。",
    "已记下。两盘共 24 个，每个准备一个独立纸袋。",
    "纸袋买多少个？",
    "按三款面包的数量，再留 10 个备用。",
  ]);
  add("recipe", "海盐卷配方", [
    "上次用了多少黄油？",
    "每个面团包入 5 克黄油。做 24 个需要 120 克。",
    "表面撒什么？",
    "刷上少量清水，再撒几粒片状海盐。",
  ]);
  add("sign", "摊位指示牌", ["摊位在哪里？", "河畔市集 B07，入口向左第二排。"]);
  return byId;
}
