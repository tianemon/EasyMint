import type { McpProtocolMode } from "@earendil-works/pi-mcp";

/** IPC statuses are metadata, not the configured credential itself. */
export const MCP_KEY_CONFIGURED = "已配置";
export const MCP_KEY_UNCONFIGURED = "未配置";

/** 配置文件、IPC 和设置表单共用的 MCP 服务器定义。 */
export interface McpServerConfig {
  type: "stdio" | "http" | "sse";
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
  /** 连接超时（毫秒）。缺省 8000，CodeGraph 缺省 30000。 */
  timeout?: number;
  /** 远程服务器需要 OAuth 登录。 */
  oauth?: boolean;
  /** OAuth 固定回调端口，缺省 31173。 */
  callbackPort?: number;
  /** 工具发现时用于说明服务器的用途。 */
  description?: string;
  /** Pi 的单次请求超时（秒）。 */
  requestTimeoutSeconds?: number;
  cwd?: string;
  protocol?: McpProtocolMode;
  exposure?: "codemode" | "deferred" | "direct" | "hidden";
  toolExposure?: Record<string, "codemode" | "deferred" | "direct" | "hidden">;
}
