/** One-time copy, never a shared agentDir. Existing EM values win on collisions. */
import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual as equal } from "node:util";
import { z } from "zod";
import { PiPlan, entryId, inside, object, safeKey, type ImportControl } from "./pi-import-plan";
import { scanResources } from "./pi-import-resources";
import { scanSessions } from "./pi-import-sessions";
import { getProviderStaticModels } from "./pi-init-static";
import type { NativeConfig } from "./native-config";
import { type JsonObject } from "./native-config-storage";
import type { PiChoices, PiImportSummary } from "../../shared/pi-config-import";

import { THINKING_ORDER } from "../../shared/thinking-levels";
import { getPiConfigSdk } from "./pi-config-sdk";
import { getMcpConfigPath, validateMcpServer, type McpServerConfig } from "./mcp-service";
import { EM_PATH, getPath, setPath } from "./em-settings-schema";

function importedMcpConfig(
  name: string,
  raw: unknown,
  validate: (name: string, raw: unknown) => JsonObject | string,
): { config: McpServerConfig; enabled: boolean } | { error: string } {
  // Pi's validator resolves exposure aliases and validates optional fields against the installed SDK.
  const native = validate(name, raw);
  if (typeof native === "string") return { error: "Pi MCP 配置格式无效" };
  if (native.auth) return { error: "暂不支持复用供应商账号的 auth.provider" };
  if (native.oauth && Object.keys(native.oauth).some((key) => key !== "callbackPort")) {
    return { error: "暂不支持除 callbackPort 外的 OAuth 参数" };
  }
  if (
    [...Object.values(native.env ?? {}), ...Object.values(native.headers ?? {})].some(
      (value) => typeof value === "string" && value.startsWith("!"),
    )
  ) {
    return { error: "暂不支持通过命令读取环境变量或请求头" };
  }
  const config: McpServerConfig = {
    type: native.url !== undefined ? "http" : "stdio",
    ...(native.command !== undefined ? { command: native.command } : {}),
    ...(native.args !== undefined ? { args: native.args } : {}),
    ...(native.env !== undefined ? { env: native.env } : {}),
    ...(native.cwd !== undefined ? { cwd: native.cwd } : {}),
    ...(native.url !== undefined
      ? {
          url: native.url,
          // Pi discovers OAuth on HTTP 401 unless an Authorization header supplies authentication.
          oauth:
            !!native.oauth || !Object.keys(native.headers ?? {}).some((key) => key.toLowerCase() === "authorization"),
          ...(native.oauth?.callbackPort !== undefined ? { callbackPort: native.oauth.callbackPort } : {}),
        }
      : {}),
    ...(native.headers !== undefined ? { headers: native.headers } : {}),
    ...(native.timeout !== undefined ? { requestTimeoutSeconds: native.timeout } : {}),
    ...(native.protocol !== undefined ? { protocol: native.protocol } : {}),
    ...(native.description !== undefined ? { description: native.description } : {}),
    ...(native.exposure !== undefined ? { exposure: native.exposure } : {}),
    ...(native.toolExposure !== undefined ? { toolExposure: native.toolExposure } : {}),
  };
  const checked = validateMcpServer(name, config);
  return checked.ok ? { config, enabled: native.enabled !== false } : { error: checked.error! };
}

const sources = [
  "models.json",
  "auth.json",
  "settings.json",
  "mcp.json",
  "sessions",
  "skills",
  "prompts",
  "extensions",
  "SYSTEM.md",
  "APPEND_SYSTEM.md",
];
function rootOf(input: string) {
  const dir = path.resolve(input);
  if (sources.some((f) => fs.existsSync(path.join(dir, f)))) return dir;
  for (const rel of ["agent", ".pi/agent"]) {
    const child = path.join(dir, rel);
    if (sources.some((f) => fs.existsSync(path.join(child, f)))) return child;
  }
  return dir;
}
export function probePiImport(input: string): PiImportSummary {
  const sourceDir = rootOf(input);
  return {
    sourceDir,
    found: sources.some((f) => fs.existsSync(path.join(sourceDir, f))),
    providers: 0,
    sessions: 0,
    projects: 0,
    conflicts: 0,
    duplicates: 0,
    invalidSessions: 0,
    providerConflictSessions: 0,
    oauth: false,
    skippedSettings: [],
    mcpServers: 0,
    mcpOAuth: false,
    skippedMcpServers: [],
  };
}
const authSchema = z.discriminatedUnion("type", [
  z.looseObject({ type: z.literal("api_key"), key: z.string().min(1) }),
  z.looseObject({
    type: z.literal("oauth"),
    access: z.string().min(1),
    refresh: z.string().min(1),
    expires: z.number(),
  }),
]);

function usesCommand(value: unknown): boolean {
  return typeof value === "string"
    ? value.startsWith("!")
    : !!value && typeof value === "object" && Object.values(value).some(usesCommand);
}
function sameServer(a: JsonObject, b: JsonObject) {
  return equal(a, b) && equal(Object.entries(a.toolExposure ?? {}), Object.entries(b.toolExposure ?? {}));
}
function alternate(name: string, taken: (key: string) => boolean) {
  const base = name.slice(0, 52) + "-pi";
  let id = base,
    i = 2;
  while (taken(id)) id = base + "-" + i++;
  return id;
}
async function servers(plan: PiPlan, mcp: JsonObject) {
  const { repo, summary } = plan;
  if (mcp.mcpServers !== undefined && !object(mcp.mcpServers)) {
    plan.warnings.push("mcp.json · mcpServers 格式无效");
    return;
  }
  const sdk = await getPiConfigSdk();
  if (!Object.keys(mcp.mcpServers ?? {}).length && mcp.autoEnableCodemode === undefined) return;
  const file = getMcpConfigPath(repo.store.getDataDir());
  const current = plan.target(file),
    em = plan.values.get(repo.files.em) ?? plan.target(repo.files.em);
  current.mcpServers ??= {};
  if (!object(current.mcpServers)) throw Error("EasyMint MCP 配置格式无效");
  const hidden = new Set<string>((getPath(em, EM_PATH.mcpHidden) ?? []) as string[]);
  const normalize = (s: string) => s.replaceAll("-", "_");
  const names = new Set(Object.keys(current.mcpServers).map(normalize));
  const reserved = new Set(Object.keys(mcp.mcpServers ?? {}).map(normalize));
  for (const [name, raw] of Object.entries(mcp.mcpServers ?? {})) {
    const imported = importedMcpConfig(name, raw, sdk.validateMcpServerConfig);
    if ("error" in imported || !safeKey(name)) {
      const reason = "error" in imported ? imported.error : "名称无效";
      summary.skippedMcpServers.push(name + "：" + reason);
      plan.entry("mcp", name, name, "invalid", { note: reason });
      continue;
    }
    const exists = names.has(normalize(name)),
      exact = Object.hasOwn(current.mcpServers, name);
    const same =
      exact && sameServer(current.mcpServers[name], imported.config) && hidden.has(name) === !imported.enabled;
    const copy = alternate(name, (s) => names.has(normalize(s)) || reserved.has(normalize(s)));
    let endpoint = imported.config.command ? path.basename(imported.config.command) : "";
    if (imported.config.url)
      try {
        endpoint = new URL(imported.config.url).host;
      } catch {
        endpoint = "";
      }
    const row = plan.entry("mcp", name, name, same ? "same" : exists ? "conflict" : "new", {
      target: exists && !same ? copy : undefined,
      options: exists && !same ? (exact ? ["skip", "copy", "replace"] : ["skip", "copy"]) : undefined,
      note: [
        imported.config.type,
        endpoint,
        imported.enabled ? "启用" : "停用",
        imported.config.exposure,
        imported.config.oauth ? "OAuth 需重新授权" : null,
        imported.config.type === "stdio" && imported.enabled ? "重载后可能启动本地命令" : null,
      ]
        .filter(Boolean)
        .join(" · "),
    });
    if (row.action === "skip") continue;
    const dest = row.action === "copy" ? copy : name;
    current.mcpServers[dest] = imported.config;
    names.add(normalize(dest));
    if (imported.enabled) hidden.delete(dest);
    else hidden.add(dest);
    if (imported.config.oauth) summary.mcpOAuth = true;
    summary.mcpServers++;
  }
  if (summary.mcpServers) {
    plan.values.set(file, current);
    if (!equal([...hidden], getPath(em, EM_PATH.mcpHidden) ?? [])) {
      setPath(em, EM_PATH.mcpHidden, [...hidden]);
      plan.values.set(repo.files.em, em);
    }
  }
  if (typeof mcp.autoEnableCodemode === "boolean") {
    const key = "mcp.autoEnableCodemode";
    const opt = plan.entry(
      "preference",
      key,
      key,
      current.autoEnableCodemode === mcp.autoEnableCodemode
        ? "same"
        : current.autoEnableCodemode === undefined
          ? "new"
          : "conflict",
      {
        action: "skip",
        options:
          current.autoEnableCodemode === mcp.autoEnableCodemode
            ? ["skip"]
            : current.autoEnableCodemode === undefined
              ? ["skip", "import"]
              : ["skip", "replace"],
        note: String(mcp.autoEnableCodemode),
      },
    );
    if (opt.action !== "skip") {
      current.autoEnableCodemode = mcp.autoEnableCodemode;
      plan.values.set(file, current);
    } else summary.skippedSettings.push(key);
  }
  if (
    current.autoEnableCodemode === false &&
    Object.entries(current.mcpServers).some(
      ([name, cfg]) =>
        !hidden.has(name) &&
        object(cfg) &&
        ((cfg.exposure ?? "codemode") === "codemode" || Object.values(cfg.toolExposure ?? {}).includes("codemode")),
    )
  )
    plan.warnings.push("MCP 自动代码模式已关闭，部分工具需要其他可用的发现入口。");
}

async function providers(plan: PiPlan, models: JsonObject, auth: JsonObject, corrupt: boolean) {
  const { repo, summary, choices } = plan;
  const ids = new Set([...Object.keys(models), ...Object.keys(auth)]);
  const current = plan.target(repo.files.models),
    credentials = plan.target(repo.files.auth);
  current.providers ??= {};
  if (!object(current.providers)) throw Error("EasyMint 模型配置格式无效");
  const live = repo.view().apiProviders.configs;
  const reserved = new Set([...Object.keys(live), ...ids]);
  const links = new Map<string, string | null>();
  for (const id of ids) {
    plan.control.signal?.throwIfAborted();
    const model = Object.hasOwn(models, id) ? models[id] : undefined,
      credential = Object.hasOwn(auth, id) ? auth[id] : undefined;
    const reject = (note: string) => {
      links.set(id, null);
      plan.entry("provider", id, id, "invalid", { note });
    };
    if (
      !safeKey(id) ||
      id.startsWith("em-image-") ||
      corrupt ||
      (model !== undefined && !object(model)) ||
      (credential !== undefined && !authSchema.safeParse(credential).success)
    ) {
      reject("供应商或凭据无效，已隔离");
      continue;
    }
    if (
      usesCommand(credential?.key) ||
      usesCommand(model?.headers) ||
      usesCommand(model?.apiKey) ||
      (Array.isArray(model?.models) && model.models.some((m: JsonObject) => usesCommand(m?.headers)))
    ) {
      reject("含动态命令凭据，请在目标端手动配置");
      continue;
    }
    if (model) {
      try {
        await repo.storage.validateModels({ providers: { [id]: model } });
      } catch {
        reject("模型定义未通过当前 SDK 校验");
        continue;
      }
    }
    const available: string[] = model?.models?.map((m: JsonObject) => m.id) ?? [];
    const selection = choices.models?.[entryId("provider", id)];
    const next =
      selection && model?.models
        ? { ...model, models: model.models.filter((m: JsonObject) => selection.includes(m.id)) }
        : model;
    if (available.length && next.models.length === 0) {
      reject("没有选择模型");
      continue;
    }
    const old = Object.hasOwn(current.providers, id) ? current.providers[id] : undefined,
      key = Object.hasOwn(credentials, id) ? credentials[id] : undefined;
    const exists = Object.hasOwn(live, id) || old !== undefined || key !== undefined;
    const identical = exists && equal(next, old) && equal(credential, key);
    // Compatible additions require identical provider-level routing and credentials.
    const { models: before = [], ...oldRoute } = old ?? {};
    const { models: after = [], ...incomingRoute } = next ?? {};
    const compatible =
      exists &&
      !identical &&
      !!next &&
      !!old &&
      equal(key, credential) &&
      equal(oldRoute, incomingRoute) &&
      after.every((a: JsonObject) =>
        before.every((b: JsonObject) => a.id !== b.id || a.type !== b.type || equal(a, b)),
      );
    const extra = compatible
      ? after.filter((a: JsonObject) => !before.some((b: JsonObject) => a.id === b.id && a.type === b.type))
      : [];
    const same = identical || (compatible && !extra.length);
    const conflict = exists && !same && !compatible;
    let endpoint = "";
    if (next?.baseUrl)
      try {
        endpoint = new URL(next.baseUrl).host;
      } catch {
        endpoint = "";
      }
    const canCopy =
      !!next?.baseUrl && !!next?.models?.length && credential?.type !== "oauth" && !getProviderStaticModels(id).size;
    const copy = alternate(id, (s) => reserved.has(s));
    const row = plan.entry("provider", id, id, same ? "same" : conflict ? "conflict" : "new", {
      options: conflict ? (canCopy ? ["skip", "copy", "replace"] : ["skip", "replace"]) : undefined,
      models: available,
      target: conflict && canCopy ? copy : undefined,
      note: [
        endpoint,
        credential?.type === "oauth" ? "OAuth" : credential || model?.apiKey ? "API Key" : "未附凭据",
        compatible && extra.length ? "合并新增模型 " + extra.length : null,
        conflict ? "同名配置不同，覆盖将替换该供应商的模型和凭据" : null,
      ]
        .filter(Boolean)
        .join(" · "),
    });
    if (row.action === "skip") {
      links.set(id, same ? id : null);
      continue;
    }
    const dest = row.action === "copy" ? copy : id;
    reserved.add(dest);
    if (next) current.providers[dest] = compatible ? { ...old, models: [...before, ...extra] } : next;
    else if (row.action === "replace") delete current.providers[dest];
    if (credential) credentials[dest] = credential;
    else if (row.action === "replace") delete credentials[dest];
    if (credential?.type === "oauth") summary.oauth = true;
    links.set(id, dest);
    summary.providers++;
  }
  if (summary.providers) {
    await repo.storage.validateModels(current);
    plan.values.set(repo.files.models, current);
    plan.values.set(repo.files.auth, credentials);
  }
  return { links, configs: current.providers as JsonObject, credentials };
}

const positive = z.int().positive();
const levels = z.enum(THINKING_ORDER);
const limits = z.strictObject({ reserveTokens: positive.optional(), keepRecentTokens: positive.optional() });
const preferences: Record<string, z.ZodType> = {
  defaultThinkingLevel: levels,
  modelThinkingLevels: z.record(z.string().regex(/^[^/]+\/.+$/), levels),
  transport: z.enum(["auto", "sse", "websocket", "websocket-cached"]),
  cacheWarming: z.enum(["off", "streaming", "idle"]).transform((v) => (v === "idle" ? "streaming" : v)),
  codemode: z.strictObject({ mode: z.literal("on").optional(), inlineBudget: z.number().nonnegative().optional() }),
  compaction: limits.extend({
    enabled: z.boolean().optional(),
    modelOverrides: z.record(z.string(), limits).optional(),
  }),
  retry: z.strictObject({
    enabled: z.boolean().optional(),
    maxRetries: z.int().nonnegative().optional(),
    baseDelayMs: positive.optional(),
    maxDelayMs: positive.optional(),
  }),
  thinkingBudgets: z.partialRecord(z.enum(["minimal", "low", "medium", "high"]), positive),
};
function settingsPlan(plan: PiPlan, source: JsonObject, p: Awaited<ReturnType<typeof providers>>) {
  const { summary, repo } = plan,
    file = repo.files.settings;
  const current = plan.target(file);
  const offer = (key: string, payload: JsonObject, note: string, automatic: boolean) => {
    const fields = Object.keys(payload);
    const same = fields.every((k) => equal(current[k], payload[k]));
    const exists = fields.some((k) => current[k] !== undefined);
    const row = plan.entry("preference", key, key, same ? "same" : exists ? "conflict" : "new", {
      note,
      options: same ? ["skip"] : exists ? ["skip", "replace"] : automatic ? ["import", "skip"] : ["skip", "import"],
    });
    if (row.action !== "skip") {
      Object.assign(current, payload);
      plan.values.set(file, current);
    }
  };
  if (source.defaultProvider !== undefined || source.defaultModel !== undefined) {
    const id = source.defaultProvider,
      model = source.defaultModel;
    const provider = p.links.has(id) ? p.links.get(id) : id;
    const def = typeof provider === "string" && safeKey(provider) ? p.configs[provider] : undefined;
    const exists =
      typeof provider === "string" &&
      safeKey(provider) &&
      typeof model === "string" &&
      model &&
      (def?.models?.some((m: JsonObject) => m.id === model && (!m.type || m.type === "chat")) ||
        getProviderStaticModels(provider).has(model) ||
        repo.view().apiProviders.configs[provider]?.models?.includes(model));
    if (
      exists &&
      (p.credentials[provider] ||
        def?.apiKey ||
        def?.authHeader === false ||
        repo.view().apiProviders.configs[provider])
    )
      offer("defaultModel", { defaultProvider: provider, defaultModel: model }, provider + " / " + model, true);
    else
      plan.entry("preference", "defaultModel", "defaultModel", "invalid", {
        note: "默认供应商、聊天模型或凭据缺失，保留当前选择",
      });
  }
  for (const [key, raw] of Object.entries(source)) {
    if (key === "defaultModel" || key === "defaultProvider" || key === "$schema") continue;
    if (!Object.hasOwn(preferences, key)) {
      summary.skippedSettings.push(key);
      continue;
    }
    const parsed = preferences[key].safeParse(raw);
    if (!parsed.success) {
      plan.entry("preference", key, key, "invalid", { note: "与当前运行时不兼容，未写入" });
      continue;
    }
    let value = parsed.data;
    if (key === "modelThinkingLevels") {
      const mapped: JsonObject = {};
      for (const [name, level] of Object.entries(value as JsonObject)) {
        const pos = name.indexOf("/"),
          id = name.slice(0, pos);
        if (p.links.get(id) === null) continue;
        mapped[(p.links.get(id) ?? id) + name.slice(pos)] = level;
      }
      if (!Object.keys(mapped).length) continue;
      value = { ...current.modelThinkingLevels, ...mapped };
    }
    offer(
      key,
      { [key]: value },
      key === "cacheWarming" && raw === "idle" ? "idle → streaming" : JSON.stringify(value),
      key === "defaultThinkingLevel",
    );
  }
}

export async function buildPiImport(
  repo: NativeConfig,
  input: string,
  choices: PiChoices = {},
  control: ImportControl = {},
) {
  const summary = probePiImport(input);
  summary.found = false;
  const src = summary.sourceDir;
  if (fs.existsSync(src) && inside(fs.realpathSync(repo.store.getDataDir()), fs.realpathSync(src)))
    throw Error("不能从 EasyMint 自己的配置目录导入");
  const plan = new PiPlan(repo, summary, choices, control);
  const invalid = new Set<string>();
  const load = (file: string) => {
    const full = path.join(src, file);
    try {
      const st = fs.lstatSync(full, { throwIfNoEntry: false });
      if (!st) return {};
      if (!st.isFile()) throw Error("not a file");
      const data = repo.storage.read(full);
      plan.track(file, data);
      return data;
    } catch {
      invalid.add(file);
      plan.warnings.push(file + " · 无法读取或解析，已跳过相关项");
      return {};
    }
  };
  const models = load("models.json"),
    auth = load("auth.json"),
    settings = load("settings.json"),
    mcp = load("mcp.json");
  if (models.providers !== undefined && !object(models.providers)) {
    invalid.add("models.json");
    plan.warnings.push("models.json · providers 格式无效");
  }
  if (settings.sessionDir && !choices.sessionDir)
    plan.warnings.push("来源指定了自定义会话目录，请用“选择会话目录”定位。");
  if (settings.defaultTools !== undefined)
    plan.warnings.push("Pi 的启动工具清单仅用于原生客户端，EasyMint 保留当前工具和权限设置。");
  const p = await providers(
    plan,
    object(models.providers) ? models.providers : {},
    auth,
    invalid.has("models.json") || invalid.has("auth.json"),
  );
  settingsPlan(plan, settings, p);
  summary.skippedSettings.push(
    ...Object.keys(mcp)
      .filter((k) => !["mcpServers", "autoEnableCodemode", "$schema"].includes(k))
      .map((k) => "mcp." + k),
  );
  await servers(plan, mcp);
  await scanResources(plan, settings);
  await scanSessions(plan, p.links);
  return plan.finish();
}
