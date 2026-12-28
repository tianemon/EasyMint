// In-memory receipts only. The settings dialog and selection state are the desktop product.
export function piImportExample(input = {}) {
  const sourceDir = "/Demo/.pi/agent";
  if (input.probe) return { sourceDir, found: true };
  const entries = [
    ["provider", "cloud", "Cloud Studio", "new", "API Key"],
    ["provider", "local", "Local Studio", "conflict", "同名配置不同，覆盖将替换该供应商的模型和凭据"],
    ["mcp", "docs", "docs", "new", "http · 启用 · deferred"],
    ["preference", "think", "defaultThinkingLevel", "new", "high"],
    ["project", "bakery", "/Demo/Bakery", "new"],
    ["session", "bread", "市集备货清单", "new"],
    ["session", "menu", "菜单页面", "same"],
    ["skill", "review", "menu-review", "new"],
    ["extension", "tools", "menu-tools.ts", "new", "需在 Pi 扩展管理中另行批准。"],
    ["prompt", "weekly", "weekly.md", "new", "导入为默认关闭的协作模式。"],
  ].map(([group, key, label, status, note]) => ({
    group,
    key,
    label,
    status,
    note,
    options: status === "same" ? ["skip"] : status === "conflict" ? ["skip", "copy", "replace"] : ["import", "skip"],
    action:
      input.decisions?.[key] ??
      (status === "new" && !["extension", "skill", "prompt"].includes(group) ? "import" : "skip"),
    models: key === "cloud" ? ["studio-large", "studio-fast"] : undefined,
    target:
      key === "local"
        ? "local-pi"
        : group === "session" || group === "project"
          ? (input.paths?.bakery ?? "/Demo/Bakery")
          : undefined,
    date: group === "session" ? "2026-12-22" : undefined,
  }));
  if (entries.find((e) => e.key === "bakery").action === "skip") entries.find((e) => e.key === "bread").action = "skip";
  return {
    sourceDir,
    found: true,
    revision: "demo",
    entries,
    skippedSettings: ["theme"],
    skippedMcpServers: [],
    oauth: false,
    mcpOAuth: false,
    ...(input.apply
      ? {
          backup: "/Demo/config-backups/pi-import",
          verified: entries.filter((e) => e.action !== "skip").length,
          activeModel: "Cloud Studio / studio-fast",
        }
      : {}),
  };
}
