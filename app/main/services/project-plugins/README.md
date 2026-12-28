# EasyMint 项目插件

在桌面项目窗口打开「设置 → 插件 → 项目插件」。默认可用的原生工具和已授权的 Pi、Skills、MCP 仍由各自来源管理。「显示内置工具」可查原生工具和内置包里的工具。「高级设置」可检查实际加载方式和插件记录。项目包按登记项目与真实工作目录隔离，切换项目不会继承另一个项目的安装、卡片或数据。

## 开发入口

- [native.ts](native.ts) 集中装配项目原生模块。已有宿主服务可以提供一个或多个 Pi 工具，保持现有调用实现和权限检查。
- [builtins.ts](builtins.ts) 提供「清单整理」与 Vitest 两个可选包，默认关闭。内置包、手动导入与 Mint 注册的包使用同一套清单、编译和执行机制。内置包可整体启停，内部工具只读。
- [sdk.ts](sdk.ts) 注册模型入口。向 `plugin_project` 发送 `{"action":"guide"}` 读取范例和参数。传 `tools` 按名称或用途查询当前项目会话的工具，查询不改变激活列表。传 `slots` 查询扩展位置，传 `skill` 查插件技能，选定包和技能后按需读取。需要完整工程时，`write` 和 `build` 使用草稿修订，`install` 使用安装修订。导入 JSON 可携带源码及构建产物。首次安装修订为 0，更新时按当前修订核对。
- [shared/project-plugins.ts](../../../shared/project-plugins.ts) 声明界面与 IPC 契约。[包协议](../mibo-packages/schema.ts) 以 `easymint.project` 标记项目目标。省略目标的旧包仍归 MiBo。双目标包可同时声明两个宿主，各自只加载对应的入口。

例如临时登记一个按行统计的 CLI，调用 `plugin_project` 时使用以下参数。

```json
{
  "action": "register_cli",
  "input": {
    "id": "count-lines",
    "title": "行数",
    "description": "统计 text 的行数，保留空行",
    "mode": "deferred",
    "cli": {
      "command": "node",
      "source": "console.log(process.argv[2].split('\\n').length)",
      "args": ["{script}", "{text}"],
      "stdin": "none"
    }
  }
}
```

注册后工具名为 `ext_count_lines`。在当前会话搜索该名称即可加载，传入 `{"text":"a\nb"}` 会得到标准输出、退出状态和工作目录。`node` 使用应用本身的 Node 环境，其他命令依赖主机已安装的程序或绝对路径。默认工作目录为项目根。参数数组按独立参数传送。此 CLI 的回执在 Pi Code Mode 中是 JSON 文本，脚本可用 `JSON.parse(await tools.ext_count_lines({text:"a\nb"})).stdout` 读取标准输出。独立 Node 操作通过第二个参数读取 `projectRoot`、`dataDir`、`signal` 和 `progress`。

**信任范围**　从模型执行项目插件代码要使用完全访问模式。手动安装前核实代码来源。页面在沙箱内，通过 `window.em.ready()` 取得当前入口提供的数据，通过 `window.em.call` 调用本页清单允许的操作。宿主代码以当前电脑账号运行，独立进程本身不提供操作系统隔离。停用后旧入口失效。程序无法撤销已经发生的外部操作。

## 入口和加载方式

页面由 `views` 声明，`commands` 关联页面或操作，`placements` 将命令放在 `em.project`、`em.file.actions`、`em.message.actions`、`em.composer.actions` 或 `em.settings`。没有贡献时相应入口不占位置。普通网页原型继续使用已有 HTML 展示能力。

| 方式 | 模型看到的内容 | 代码模式 |
| --- | --- | --- |
| direct | 直接声明 | 可调用 |
| model-only | 直接声明 | 不可调用 |
| deferred | 搜索后加载 | 可按已知名称调用 |
| codemode | 默认不逐项声明，可搜索加载 | 列出并可调用 |
| 禁用 | 隐藏 | 不可调用 |

工具可继承插件配置。项目级默认按需加载，快捷 CLI 未指定模式时默认直接加载。SDK 负责刷新和重放。恢复时按当前会话分支、安装身份、契约及有效配置复核旧的激活记录。项目插件与 MCP 共用 SDK 的搜索和代码模式入口。完全访问模式下，已知名称的按需插件工具也可在代码模式中直接调用，单项声明不随此次调用加入后续请求。交互确认、安装管理和委派控制由模型直接调用，已配置的联网搜索和网页抓取保持直接加载。

## 交互卡片

- `ui_catalog` 可用 query 搜索或用 ids 批量查询。detail 支持 summary、contract、example，limit 和 cursor 控制返回范围。组件全集留在宿主。
- `render_ui` 可传 `{"root":{"type":"core/changes@1"},"fallback":"可直接告诉我需要复核的文件"}`。加 `props.turnId` 可选定已有变更回合。更新时带 uiId 和 expectedRevision，同次请求重试可使用相同 opId。stored 表示卡片已保存。
- 启用 Vitest 包后，项目根已有 Vitest JSON 报告 `vitest-results.json` 时，`ext_vitest_failures` 返回数据引用。将 `{"type":"test-kit/failures@1","bind":{"items":{"ref":"返回的 data.ref"}}}` 用作 root。可点「重跑所选」通过本项目 Vitest 重跑，也可将所选 ID 和来源引用交给 Mint。批次变化或实际执行范围不符会报错。需要原始数据可用 `plugin_project` 的 data 操作按引用读取。
- 勾选、筛选、折叠、固定和插件操作不调用模型。提交给 Mint 才进入聊天。重开卡片读取快照与回执，旧动作不会自动执行。卡片更新保留相同字段的文字和仍存在的选项，更换数据来源时不沿用旧选择。固定卡片在原会话内可直接提交，切换会话后可返回原会话再提交。固定入口关联原会话，删除会话会同时清理该会话的固定入口、选择和数据引用。卡片仅用于项目聊天，定时执行时由 Pi 隐藏界面声明，实际调用也检查当前回合。

验证可运行 `npm test -- app/main/services/project-plugins/ app/main/services/agent-context-rules.integration.test.ts` 和 `node scripts/smoke-project-plugins.cjs`。桌面演示与交互回归见 [demo](../../../../demo/README.md)。
