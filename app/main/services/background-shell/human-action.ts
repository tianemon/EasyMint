/** Only terminal input prompts generate cards. Mint reads ordinary output and chooses which links to share. */
import { stripAnsi } from "./encoding";

export interface HumanAction {
  kind: "prompt";
  key: string;
  hint: string;
}

const TAIL_CHARS = 4096;
const MAX_HINT = 200;

/** 明确的「在等人」提示：命中即 explicit（这些词几乎不会出现在普通输出里） */
const PROMPT_PATTERNS: RegExp[] = [
  /\bpress\s+(?:enter|return|any\s+key|space)\b/i,
  /\benter\s+(?:the\s+)?(?:code|verification\s+code|one[-\s]?time\s+code|otp|password|passphrase)\b/i,
  /\b(?:verification|one[-\s]?time|device|login)\s+code\s*[:：]/i,
  /\bpassword\s*[:：]\s*$/i,
  /\[\s*[yYnN]\s*\/\s*[yYnN]\s*\]/,
  /\(\s*[yY]\s*\/\s*[nN]\s*\)/,
  /\bcontinue\?\s*$/i,
  /\bwaiting\s+for\s+(?:your\s+)?(?:input|confirmation)\b/i,
  /\bto\s+(?:continue|proceed),?\s+(?:please\s+)?(?:press|enter)\b/i,
  // 验证码型 2FA：npm 的 EOTP 分支只打印提示、不给链接（`provide ... by passing --otp=<code>`），
  // 只认链接会让这类"在等人"完全静默。
  /\b(?:requires?\s+(?:an?\s+)?one[-\s]?time\s+password|--otp\b|<otp>|otp\s*[:=]\s*<)/i,
];

// grep/rg hits and quoted source examples are not terminal prompts.
const SOURCE_LINE = /^\s*(?:\d+[:-]\s*)?(?:\/\/|\/\*|\*\s+`|\S+?\.\w+[:-]\d+[:-]|(?:const|let|var)\s+\w+\s*=|(?:expect|assert|console\.\w+)\s*\(|["'`].*["'`]\s*[,;]?\s*$)/;

/** 归一化去重键文本：小写、压缩空白、数字折叠（`Enter code: 123456` 与 `: 654321` 视为同一条） */
function normalizeKey(text: string): string {
  return text.toLowerCase().replace(/\d+/g, "#").replace(/\s+/g, " ").trim();
}

/** 命中的单行原文：剥 ANSI、取提示所在行、压缩空白、截断 */
function lineOf(rawLine: string): string {
  const s = rawLine.replace(/\s+/g, " ").trim();
  return s.length > MAX_HINT ? `${s.slice(0, MAX_HINT)}…` : s;
}

/**
 * 逐进程的识别器：喂解码后的原始输出片段，返回**本次新增**的人工操作候选。
 *
 * 做法是「保留尾部窗口 + 每次整体重扫 + 按键去重」，不用游标：
 * 提示常被 chunk 切断（`Press EN` | `TER`），游标会漏；而重扫 4KB 的代价可以忽略，
 * 重复命中天然被 key 挡掉。
 */
export class HumanActionDetector {
  private tail = "";
  private seen = new Set<string>();

  feed(chunk: string): HumanAction[] {
    if (!chunk) return [];
    // ANSI 会插在提示词中间（`\x1b[1mPress ENTER\x1b[0m`），匹配前必须剥掉
    this.tail = stripAnsi(this.tail + chunk);
    if (this.tail.length > TAIL_CHARS) this.tail = this.tail.slice(-TAIL_CHARS);

    const found: HumanAction[] = [];
    const lines = this.tail.split(/\r\n|\r|\n/);
    for (const rawLine of lines) {
      // Keep URL-bearing lines in the output only, even when they also mention a key press.
      if (!rawLine.trim() || rawLine.includes("://") || SOURCE_LINE.test(rawLine)) continue;
      const prompt = this.matchPrompt(rawLine);
      if (prompt && !this.seen.has(prompt.key)) {
        this.seen.add(prompt.key);
        found.push(prompt);
      }
    }
    return found;
  }

  private matchPrompt(line: string): HumanAction | undefined {
    for (const re of PROMPT_PATTERNS) {
      const m = re.exec(line);
      if (!m) continue;
      // 只取到命中片段为止的原文：`Enter code: 123456` 这种行会把**用户输入的验证码**
      // 一起带进会话（进而进模型上下文与落盘历史）。计划要求不回显输入内容，
      // 而终端程序的提示行恰恰可能回显刚收到的码。命中之后若还有长数字串，直接截断；
      // 没有数字（`Press ENTER to continue`）则保留整行，可读性不受影响。
      const hitEnd = (m.index ?? 0) + m[0].length;
      const rest = line.slice(hitEnd);
      const hint = lineOf(/\d{4,}/.test(rest) ? line.slice(0, hitEnd) : line);
      return {
        kind: "prompt",
        // 键取命中片段而非整行：npm 进度行会带变化的前缀，整行会让去重失效
        key: `prompt:${normalizeKey(m[0])}`,
        hint,
      };
    }
    return undefined;
  }
}

/** 纯函数入口（测试/一次性扫描用）：一次性扫完整段输出 */
export function detectHumanActions(text: string): HumanAction[] {
  return new HumanActionDetector().feed(text);
}
