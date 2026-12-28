#!/usr/bin/env node
/**
 * `~/.easymint` 落盘条目 × 保护清单 的一致性守卫。
 *
 * **为什么需要**：`access-policy.ts` 的三份保护清单是**按名字逐个列举**的，不受类型系统保护 ——
 * 新增一个落盘文件时，没有任何机制提醒去登记它。实测代价（2026-09-24）：
 * `mcp-instructions.json` 的内容会在工具搜索结果中进模型上下文；若漏在清单外，
 * 完全访问档下可被改写，成为持久化的第三方文本注入通道。
 * 这与 `check-deps.mjs` 属同一类问题：**靠人记得住的约定，迟早会漏**。
 *
 * **判据**：源码里出现的每个 `emHome()/<条目>`（最多取两段）都必须在下面的 `DECLARED` 表里
 * 显式登记，并声明保护档；随后与 `access-policy.ts` 的真实清单交叉核对：
 *   - `klass` ≠ `none` → 必须出现在对应函数的清单里（credential/persistence/state）；`also` 可要求第二档
 *   - `klass` = `none` → 必须**不**出现在任何清单里（写了就是清单与表打架）
 * 匹配取**最长前缀**：`agent/auth.json` 命中自身条目而非父目录 `agent`。
 *
 * **覆盖的写法**：
 *   path.join(emHome(), "a", "b.json")   `${emHome()}/a.json`   path.join(DATA_DIR, "a.json")
 *   path.join(emAgentDir(), "a.json")                                ← 容器型helper，还原成 agent/a.json
 *   path.join(path.dirname(getMcpConfigPath()), "a.json")      ← 间接派生，见 INDIRECT
 * 别名取自 `const X = emHome()` 的既有惯例（DATA_DIR / MANAGED_DIR / EM_HOME）。
 * **已知边界**：把 emHome 再往下传（当参数递给别的函数）的写法扫不到；用了新的间接写法而不在
 * INDIRECT 里登记，那个文件也会逃过扫描（实测：mcp-instructions.json 就是 `dirname(getMcpConfigPath())`
 * 写的，第一版脚本没认出来）。脚本的价值是把"漏登记"从"没人知道"变成"构建期必红"——
 * 前提是它认得的写法覆盖了你用的那种。
 * 别名按**名字**匹配（DATA_DIR / MANAGED_DIR / EM_HOME），不校验它是否真的等于 emHome()：
 * 将来若出现同名却指向别处的变量，脚本会误报并要求登记 —— 这是刻意的取舍（宁可吵，不要漏）。
 *
 * 用法：node scripts/check-em-home-paths.mjs（已接入 `npm run lint`）；有问题时 exit 1。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCAN_DIR = "app";
const POLICY_REL = "app/main/services/permission/access-policy.ts";

/** 保护档 → access-policy 的对应函数 */
const KLASS_FN = {
  credential: "protectedCredentialPaths",
  persistence: "protectedPersistencePaths",
  state: "protectedStatePaths",
};

/**
 * 逐条登记的落盘条目。**新增落盘文件时必须在这里加一行**，并想清楚它的保护档。
 * `why` 是给下一个人的理由，不是装饰 —— 写"待定"也要写清待定的是什么。
 */
const DECLARED = [
  // ── credential：高敏凭据（只读档与标准档都不可读；完全访问免读、但仍禁写）──
  { entry: "em-settings.json", klass: "credential", why: "含API 密钥与供应商设置" },
  { entry: "mintbot", klass: "credential", also: "persistence", why: "宿主管理的 SOUL.md、Agent 交接记录与会话历史" },
  { entry: "delivery-views", klass: "persistence", why: "交由外部编辑器的交付副本可能包含用户独有编辑" },
  { entry: "chat-assets", klass: "persistence", why: "聊天交付的来源、版本和快照仅由宿主提交" },
  { entry: "pasted-text", klass: "persistence", why: "对话中用户粘贴文本的持久原件，只允许宿主写入" },
  { entry: "browser-artifacts", klass: "persistence", why: "浏览器文件交接的暂存目录，由宿主受控读写" },
  { entry: "shell-log-maintenance", klass: "persistence", why: "已关闭 shell 日志身份收据，仅宿主用于定向回收" },
  { entry: "run-dependencies", klass: "persistence", why: "Windows 项目依赖安装的中断回执决定宿主是否重跑安装" },
  { entry: "memory", klass: "credential", also: "persistence", why: "全局／项目 Markdown 记忆及迁移备份，仅经受控入口读写" },
  { entry: "project-workspaces.json", klass: "credential", also: "persistence", why: "用户选择的项目工作目录授权" },
  { entry: "project-plugins", klass: "credential", also: "persistence", why: "项目插件安装、执行回执和会话界面状态由项目宿主管理" },
  { entry: "scheduled-tasks", klass: "credential", also: "persistence", why: "定时任务授权、运行回执和独立会话仅由宿主管理" },
  { entry: "scheduled-workspace", klass: "none", why: "无项目定时任务的工作区，按现有工作区权限读写" },
  { entry: "config-backups", klass: "credential", also: "persistence", why: "配置迁移备份可能同时含凭据、提示词和模板，不得经普通工具改写" },
  { entry: "agent/mcp-auth-v2.json", klass: "credential", why: "Pi MCP URL 绑定的系统钥匙串密文" },
  { entry: "agent/mcp-auth-v2.json.lockdir", klass: "credential", why: "MCP 凭据读改写锁" },
  { entry: "agent/mcp-auth-refresh-locks", klass: "credential", why: "跨进程 OAuth 刷新锁" },
  { entry: "agent/mcp.log", klass: "credential", why: "第三方 server 日志可能携带敏感信息" },
  { entry: "agent/mcp.log.1", klass: "credential", why: "轮换后的 MCP 日志" },
  { entry: "agent/mcp-auth.json", klass: "credential", why: "已停用的历史 MCP OAuth 密文；不再迁移或读取，保留凭据保护" },
  { entry: "mcp-oauth.json", klass: "credential", why: "已停用的历史 OAuth 文件；磁盘上可能仍有凭据，保留保护" },
  { entry: "environment.sh", klass: "credential", why: "宿主导出的环境变量（可能含密钥）" },
  { entry: ".control-tmp", klass: "credential", why: "宿主控制通道的临时区" },
  { entry: "agent/auth.json", klass: "credential", why: "模型供应商登录凭据" },

  // ── persistence：完全访问也禁止改写（改一次 = 绕过整个判定层或影响模型行为）──
  { entry: "agent/mcp.json", klass: "persistence", why: "决定下次会话启动哪些本地进程；已归位到 agent 层（与 Pi 同层）" },
  { entry: "mcp.json", klass: "persistence", why: "上面的旧位置，只作迁移来源与回落读取期间的兜底" },
  { entry: "agent/mcp-instructions.json", klass: "persistence", why: "已停用的历史服务器自述；保留写保护，兼容旧版应用回退" },
  { entry: "mcp-instructions.json", klass: "persistence", why: "已停用的历史服务器自述旧位置；保留写保护" },
  { entry: "agent/AGENTS.md", klass: "persistence", why: "Mint 跨项目全局规则" },
  { entry: "agent/AGENTS.override.md", klass: "persistence", why: "Mint 全局规则优先入口" },
  { entry: "agent/settings.json", klass: "persistence", why: "agent 运行期设置" },
  { entry: "agent/models.json", klass: "persistence", why: "模型清单，可把请求转发到别的端点" },
  { entry: "system-prompts.json", klass: "persistence", why: "旧格式提示词，保留以便回退和导入" },
  { entry: "system-prompts-v2.json", klass: "persistence", why: "现行角色、执行模板和协作模式配置" },

  // ── state：标准 / 只读档保护，完全访问放开 ──
  { entry: "session-cache", klass: "state", why: "会话状态（权限模式、思考等级）" },

  // ── none：明确不保护。逐条登记的意义是"有人想过并给了理由"，不是"随便放行"──
  { entry: "agent", klass: "none", exact: true, why: "仅容器目录；未知子项不得继承 none" },
  { entry: "agent/sessions", klass: "none", why: "会话记录" },
  { entry: "agent/skills", klass: "none", why: "技能目录按普通路径处理" },
  { entry: "agent/models-store.json", klass: "persistence", why: "pi SDK 的模型存储，与 agent/models.json 一同参与 ModelRuntime 构建" },
  { entry: "pi-agent/models-store.json", klass: "none", why: "历史位置，只作迁移来源" },
  { entry: "sessions", klass: "none", why: "历史位置，只作迁移来源" },
  { entry: "electron", klass: "none", why: "Electron userData（Chromium 缓存）" },
  { entry: "projects", klass: "none", why: "pi SDK 的项目会话目录" },
  { entry: "usage-snapshots.json", klass: "none", why: "仅用于额度界面的历史快照与不可逆凭据指纹，不含密钥，不参与模型上下文或执行权限" },
  { entry: "projects.json", klass: "none", why: "项目清单（路径与最近打开时间）" },
  { entry: "desktop-app-icon.json", klass: "none", why: "本机应用图标布尔选项，不含路径、凭据或执行权限" },
  { entry: "native-config-transaction.json", klass: "credential", also: "persistence", why: "配置恢复日志可含凭据、权限和项目改名前后的数据" },
  { entry: ".cleanup-pending.json", klass: "credential", also: "persistence", why: "项目改名后仅宿主可安排原目录清理" },
  { entry: "migration-cache", klass: "none", why: "迁移用的临时包" },
  { entry: "migration-ignore", klass: "none", why: "迁移忽略清单" },
  { entry: "uploads", klass: "none", why: "可能含唯一的聊天附件原件。保留普通用户授权读写；不按目录和日期清理" },
  { entry: "uploads/.meta.json", klass: "persistence", why: "临时提取副本的退役身份收据，只允许宿主登记" },
  { entry: "device-id.json", klass: "none", why: "本机标识" },
  { entry: "paired-devices.json", klass: "credential", also: "persistence", why: "含配对密钥，写入还会改变设备认证" },
  { entry: "paired-mobile-devices.json", klass: "credential", also: "persistence", why: "含 sharedSecret，写入还会改变设备认证" },
  { entry: "skills", klass: "none", why: "技能目录按普通路径处理" },
  { entry: "runtime-tools", klass: "persistence", why: "内置可执行运行时，改写会影响后续命令执行" },
  { entry: "managed-skills", klass: "none", why: "技能目录按普通路径处理" },
  { entry: "skill-registry.json", klass: "none", why: "只是登记表；注入内容来自技能文件本身，它只决定可见性" },
  { entry: "experiences", klass: "credential", also:"persistence", why: "旧经验正文和索引在升级校验后清理" },
  { entry: "experiences.json", klass: "credential", also:"persistence", why: "早期经验原件，升级时转换为历史 Markdown" },
  { entry: "experiences-archive.json", klass: "credential", also:"persistence", why: "早期已归档经验及其归档原因" },
  { entry: "learn-state.json", klass: "none", why: "历史自动沉淀节流状态，首次上线时仅清理，不再导入或读写" },
  { entry: "agent-templates.json", klass: "persistence", why: "id + 名称 + 描述拼进 task 工具描述" },
  { entry: "session-types.json", klass: "none", why: "只切换提示词档位（mint/designer），不能注入文本" },
  { entry: "session-pins.json", klass: "none", why: "会话置顶（UI 状态）" },
  { entry: "pinned-sessions.json", klass: "none", why: "会话置顶（UI 状态）" },
  { entry: "archived-sessions.json", klass: "none", why: "会话归档（UI 状态）" },
  { entry: "session-titles.json", klass: "none", why: "会话标题（UI 状态）" },
  { entry: "runtimes", klass: "none", why: "沙盒运行区（标准档本来就在 allowWrite 里）" },
  { entry: "logs", klass: "none", why: "日志" },
];

const ALIASES = ["DATA_DIR", "MANAGED_DIR", "EM_HOME"];
const LITERALS = String.raw`((?:"[^"]+"\s*,\s*)*"[^"]+")`;
/**
 * 间接派生：`path.dirname(getMcpConfigPath())` 就是 **emAgentDir()**（`~/.easymint/agent/`，
 * MCP 配置已归位到该层，与 Pi 摆放 mcp.json 的一层一致）。
 * **新增这类间接写法时必须在这里补一条**，否则那个新文件会逃过扫描 ——
 * 这正是本脚本的软肋：它认形式，而形式是可以绕的（实测：mcp-instructions.json 就是这么写的）。
 */
const INDIRECT = [
  /join\(\s*this\.store\.getDataDir\(\)\s*,\s*((?:"[^"]+"\s*,\s*)*"[^"]+")/g,
  /join\(\s*path\.dirname\(getMcpConfigPath\(\)\)\s*,\s*((?:"[^"]+"\s*,\s*)*"[^"]+")/g,
];
const PATTERNS = [
  { re: new RegExp(String.raw`emHome\(\),\s*${LITERALS}`, "g"), kind: "direct" },
  { re: new RegExp(String.raw`\bjoin\(\s*(?:${ALIASES.join("|")})\s*,\s*${LITERALS}`, "g"), kind: "alias" },
  { re: new RegExp(String.raw`\$\{emHome\(\)\}\/([^/"'\s` + "`" + String.raw`]+)`, "g"), kind: "template" },
  ...INDIRECT.map((re) => ({ re, kind: "indirect" })),
  /**
   * `emAgentDir()`（`~/.easymint/agent`，见 utils/paths.ts）落在 emHome 下**一级**，
   * 所以扫到 `path.join(emAgentDir(), "mcp.json")` 必须还原成 `agent/mcp.json` 再去比表——
   * 否则条目会以裸 `mcp.json` 的身份匹配到旧位置的登记行，看起来"已登记"实则对不上。
   */
  { re: new RegExp(String.raw`emAgentDir\(\),\s*${LITERALS}`, "g"), kind: "agent-dir", prefix: "agent" },
];

/** 源码里出现的路径前缀（相对 emHome 的容器目录），见 PATTERNS 的 `prefix` */
const KIND_PREFIX = { "agent-dir": "agent" };

function lineAt(content, index) {
  return content.slice(0, index).split("\n").length;
}

/** 从源码里抽出所有 `emHome()/<条目>`（最多两段；含变量插值的段跳过） */
function entriesIn(content, collect) {
  for (const { re, kind } of PATTERNS) {
    for (const m of content.matchAll(re)) {
      const segs = [...m[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]);
      let raw = segs.length > 0 ? segs.slice(0, 2).join("/") : m[1];
      if (!raw || raw.includes("${") || raw.includes("\\")) continue;
      // 容器型 helper（如 emAgentDir()）自身是 emHome 下的一层，拼回去才是完整相对路径
      const prefix = KIND_PREFIX[kind];
      if (prefix) raw = `${prefix}/${raw}`;
      collect(raw, lineAt(content, m.index ?? 0));
    }
  }
}

/** 递归收集源文件（跳过测试：测试自己的临时落盘不算产品条目） */
function collectFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "dist" || entry.name === "node_modules") continue;
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...collectFiles(abs));
    else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) out.push(abs);
  }
  return out;
}

/** 解析 access-policy.ts：条目 → 它出现在哪些 protectedXxx 函数里 */
function policyIndex(content) {
  const index = new Map();
  let fn = null;
  for (const line of content.split("\n")) {
    const decl = line.match(/^export function (protected\w+)/);
    // 只跟踪真正承载保护清单的三个函数（`protectedWriteRoots` / `protectedDevicePaths` 等不参与）
    if (decl) fn = Object.values(KLASS_FN).includes(decl[1]) ? decl[1] : null;
    else if (/^\}/.test(line)) fn = null;
    if (!fn) continue;
    const add = (entry) => {
      if (!index.has(entry)) index.set(entry, new Set());
      index.get(entry).add(fn);
    };
    entriesIn(line, add);
    if (/^\s*browserArtifactDirectory\(\),?\s*$/.test(line)) add("browser-artifacts");
  }
  return index;
}

/** 最长前缀匹配；`exact` 容器只匹配自身，未知子项不得继承它的 none 档。 */
function declaredFor(entry) {
  let best = null;
  for (const d of DECLARED) {
    if (entry === d.entry || (!d.exact && entry.startsWith(d.entry + "/"))) {
      if (!best || d.entry.length > best.entry.length) best = d;
    }
  }
  return best;
}

function main() {
  const files = collectFiles(path.join(ROOT, SCAN_DIR));
  const policy = policyIndex(fs.readFileSync(path.join(ROOT, POLICY_REL), "utf-8"));
  const problems = [];
  const hits = new Set();
  if (declaredFor("agent/__unregistered_guard_probe__.json")) {
    problems.push("agent 容器吞掉了未知子项，落盘清单守卫失效");
  }

  // 表自身的自检：同名两条会各自被"档位核对"检查一遍，报出的信息互相矛盾（维护者会被绕晕），
  // 而且 resolveTableEntry 只会采用其中一条 —— 先挡住这种表。
  const seenEntry = new Set();
  for (const d of DECLARED) {
    if (seenEntry.has(d.entry)) problems.push(`DECLARED 表重复登记：${d.entry}（同一档位只应有一行）`);
    seenEntry.add(d.entry);
  }

  for (const abs of files) {
    const rel = path.relative(ROOT, abs).split(path.sep).join("/"); // Windows 下 path.sep 是 \，与 POLICY_REL 的 / 不一致
    if (rel === POLICY_REL) continue; // 清单本身单独解析
    const content = fs.readFileSync(abs, "utf-8");
    entriesIn(content, (entry, line) => {
      hits.add(entry);
      if (!declaredFor(entry)) problems.push(`未登记：${rel}:${line} 用了 emHome()/${entry}，DECLARED 表里没有它`);
    });
  }

  for (const d of DECLARED) {
    const inFns = policy.get(d.entry) ?? new Set();
    if (d.klass === "none") {
      if (inFns.size > 0) {
        problems.push(`表与清单打架：${d.entry} 登记为 none，却出现在 ${[...inFns].join(" / ")}`);
      }
      continue;
    }
    for (const klass of [d.klass, ...(d.also ? [d.also] : [])]) {
      const want = KLASS_FN[klass];
      if (!inFns.has(want)) {
        problems.push(
          `漏进清单：${d.entry} 登记为 ${klass}，但 ${want} 里没有它` +
            (inFns.size > 0 ? `（实际出现在 ${[...inFns].join(" / ")}）` : ""),
        );
      }
    }
  }

  // 反向检查：清单里登记了、DECLARED 表却没有的条目 —— 此前只查"表 → 清单"一个方向，
  // 只加清单不加表会静默通过（守卫自身的检测缺口，2026-09-24 自查时发现）
  for (const [entry, fns] of policy) {
    if (!declaredFor(entry)) {
      problems.push(`清单里有 emHome()/${entry}（${[...fns].join(" / ")}），但 DECLARED 表没登记它`);
    }
  }

  if (problems.length === 0) {
    // 按"是否被任何命中覆盖"判断，而不是精确相等：只出现 agent/settings.json 时，
    // 父条目 agent 不该被报成"未命中"
    const covered = new Set([...hits].map((h) => declaredFor(h)?.entry).filter(Boolean));
    const idle = DECLARED.filter((d) => !covered.has(d.entry)).map((d) => d.entry);
    console.log(
      `[check-em-home] ✓ 扫描 ${files.length} 个源文件，命中 ${hits.size} 个落盘条目，全部登记且与保护清单一致` +
        (idle.length > 0 ? `（下列登记项未在产品代码里命中：${idle.join("、")}——由依赖库写入，或其写法未被扫描覆盖）` : ""),
    );
    return 0;
  }

  console.error(`[check-em-home] ✗ 发现 ${problems.length} 处问题：`);
  for (const p of problems) console.error(`   ${p}`);
  console.error(
    "\n处置：新增落盘文件时在 scripts/check-em-home-paths.mjs 的 DECLARED 表登记保护档\n" +
      "      （credential/persistence/state/none，none 也要写理由），\n" +
      "      然后按档位把它加进 access-policy.ts 对应函数的清单。\n" +
      "      判断依据：内容会进模型上下文或决定后续执行能力 → persistence；含凭据 → credential；\n" +
      "      只影响本机 UI 状态且不构成提权 → none。",
  );
  return 1;
}

process.exit(main());
