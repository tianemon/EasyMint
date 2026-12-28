# 权限与数据

EasyMint 是 Electron 桌面应用，内置 Pi SDK。默认数据目录为 `~/.easymint/`，可由 `EASYMINT_HOME` 指定。会话在 `agent/sessions/`，模型、登录和用户级 MCP 配置在 `agent/` 下的 `models.json`、`auth.json` 和 `mcp.json`。用户技能在 `skills/`，Mint 管理的技能在 `managed-skills/`。应用设置在 `em-settings.json`。凭据文件和备份可能含明文密钥，排查时避免展示其内容。

只读模式可查看获准内容，不运行命令、修改项目或联网。标准模式使用工作区和系统沙盒等限制。完全访问允许使用本机环境，不使用系统沙盒。权限决定可执行范围，具体操作仍以用户委托为准。命令输出可能随对话发送给模型供应商，避免输出无关的密钥。
