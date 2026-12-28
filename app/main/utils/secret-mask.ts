/**
 * 用于诊断、记忆等场景的启发式遮盖，仅匹配部分键值和 URL 凭据。
 * 可能误改源码或配置，也可能漏掉凭据，不能替代权限检查或用于改写 Shell 工具回执。
 */
const KEY_VALUE_RE =
  /(\b(?:password|passwd|secret|api[_-]?key|access[_-]?key|private[_-]?key|client[_-]?secret|auth[_-]?token|session[_-]?token|bearer)\b\s*[:=]\s*)(["']?)([^\s"',;{}]{4,})/gi;

const URL_CRED_RE = /([a-z][a-z0-9+.-]*:\/\/)([^/\s:@]+):([^/\s@]+)@/gi;

/** 对文本做凭据脱敏（幂等：打码结果不会再命中规则）。按行处理保持结构。 */
export function maskSecrets(text: string): string {
  return text
    .split("\n")
    .map((line) => line.replace(KEY_VALUE_RE, "$1$2***").replace(URL_CRED_RE, "$1$2:***@"))
    .join("\n");
}
