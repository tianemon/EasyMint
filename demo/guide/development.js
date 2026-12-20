// Offline service receipts. No commands run in visitors' browsers.
// Yield one point at a time so the capture driver can wait for the real UI.
export function* development({ stream, demo, openPage, closePage }) {
  const provider = { model: "deepseek-v4-flash", provider: "deepseek" };
  function* words(value, prefix) {
    const timestamp = Date.now();
    stream("message_start", { timestamp });
    const units = value.match(/\s*(?:`[^`]+`|\S)/gu);
    let text = "";
    for (const [i, ch] of units.entries()) {
      text += ch;
      const partial = i + 1 < units.length;
      stream("message", {
        ...provider,
        blocks: [{ type: "text", text }],
        partial,
        timestamp,
        ...(!partial
          ? { durationMs: Date.now() - timestamp, stopReason: "stop" }
          : {}),
      });
      yield prefix + "-" + i;
    }
  }
  function* tool(key, name, input, content, durationMs) {
    const id = "demo-" + key,
      timestamp = Date.now();
    const event = { toolName: name, toolCallId: id };
    stream("message_start", { timestamp });
    stream("message", {
      ...provider,
      blocks: [{ type: "tool_use", id, name, input }],
      partial: false,
      timestamp,
    });
    stream("tool_progress", { ...event, toolArgs: input });
    yield key + "-running";
    stream("tool_done", { ...event, durationMs });
    stream("tool_result", { ...event, content, text: content, isError: false });
    yield key + "-done";
  }
  stream("turn_start");
  yield "pending";
  yield* words(demo.prelude, "plan");
  yield* tool(
    "page",
    "write",
    { path: "web/index.html" },
    "已写入 web/index.html",
    3120,
  );
  yield* tool(
    "show",
    "show_prototype",
    { path: "web/index.html" },
    "已在项目内置浏览器打开。",
    860,
  );
  openPage();
  yield "preview";
  yield* tool(
    "probe",
    "browser",
    { action: "snapshot", tabId: 1 },
    "古法 · 个股分析\n股票名称或代码\n分析演示",
    740,
  );
  closePage();
  yield* tool(
    "package",
    "bash",
    { command: "bash android/build.sh" },
    "已生成 android/obj/GuFa.apk",
    4900,
  );
  yield* words(demo.answer, "handoff");
}
