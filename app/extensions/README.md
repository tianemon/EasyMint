# MiBo 内置扩展

[注册表](../shared/mibo-features.ts)决定可用扩展和入口顺序。手机的「功能」页与桌面 MiBo 的「更多」共用注册信息。各扩展随应用发布，主机按实例保存开关。管理设备可以单独启停；关闭不会删除文档，也不取消已委托的提醒或任务。

| 目录 | 职责 |
| --- | --- |
| [library](library/) | 资料库真实目录、按委托归档、传输、回收站、共享界面与工具 |
| [ledger](ledger/) | 收支明细、修订、统计、CSV 与记账工具，复用页面通道，独立存储 |
| [notes](notes/) | 笔记编辑器、清单、委托、导出和 MiBo 内置笔记工具 |
| [journal](journal/) | 册页、画布、图层、素材、试贴、导出和绘图工具 |
| [共享编辑器](../renderer/src/components/paper/) | 导航、弹层、主题、冲突处理和手机 WebView 入口 |
| [主机](../main/services/paper/) 与 [共享协议](../shared/paper/) | 保存、同步、动作回执和附件 |

每个目录包含声明入口的 `manifest.ts`、界面目录 `renderer/` 和主机侧 `tools.ts`。入口清单只导入静态声明。客户端只加载界面代码，凭据与执行检查留在主机。

## 新增通用插件

日常功能优先使用 [MiBo 插件包](../../resources/prompts/mibo-skills/plugin-development/references/contract.md)。单个目录放 manifest.json、业务代码、页面、技能和测试。只有页面时可用单文件 HTML，不必声明模型工具。目录仅放需要发布的 UTF-8 项目文件。打包器跳过隐藏文件、node_modules 和旧的 .mibo.json，不能自动识别源码中的密钥。

- 作为内置功能，将目录放到 app/extensions/插件ID/，或在该目录仅放完整的 plugin.json。运行 `npm run generate:mibo-index`。主机编译前也会刷新索引。含 npm 依赖的项目先制作带构建产物的 plugin.json。
- 作为安装包，运行 `npm run pack:mibo-plugin -- 源目录 输出.mibo.json`。也可以直接把 [示例](../../resources/prompts/mibo-skills/plugin-development/references/list-kit.json) 当输入。使用依赖时传 `--dependencies`。命令不会覆盖已有文件、执行测试或直接安装。
- MiBo 现场开发使用 `plugin_project`，界面从「插件」导入同一格式。两者使用同一个 [编译器](../main/services/mibo-packages/build.ts) 和 [运行时](../main/services/mibo-packages/runtime.ts)。菜单和页面遵循 [页面契约](../../resources/prompts/mibo-skills/plugin-development/references/pages.md)。同一个包可以独立更新，旧客户端没有页面容器时需要先升级一次。

主机在每个实例的 plugins/catalog.sqlite 分别存放草稿、构建产物、版本、激活信息和操作记录。用户数据在 plugins/data/安装标识 中。插件运行于主机服务账号的独立进程。按需发现使用 Pi 原生工具注册和搜索，页面与技能的内容不会随每轮请求发送。

## 维护已有的原生内置扩展

1. 建独立目录和清单，使用稳定的 ID、Lucide 图标、名称、本地化键、页面类型和默认开关。提供 host.ts 工具工厂和 renderer/index.ts 页面入口。构建时从各目录生成原生绑定、功能表和页面表。
2. 确认组件适配已有容器。当前 `paper` 容器承载笔记、手账、记账和资料库，其他类型的扩展可以单独实现容器和存储。已有文档的归属由 `paperSection` 判断。
3. 管理端使用 `set-extension` 提交单项修改。主机校验连接和管理权限，复用现有能力设置。涉及读写、工具或异步任务时，在执行边界重新检查状态。注册清单本身不会授予权限。
4. 在桌面仓库运行 `node scripts/build-mibo-paper.mjs` 同步手机资源和声明，用 `--check` 检查两端。补上禁用、断线、恢复、切换主机和两个入口的交互测试。

启用笔记扩展后，MiBo 内置工具可管理所有未移入回收站的笔记。手账绘图只在用户提交的创作会话中执行。

## MiBo 服务端的会话工具

主会话、已绑定本人的平台来信、通用会话和定时新会话共用 [工具装配](../main/services/mibo-modules.ts) 与 [扩展注册入口](../main/services/mibo-agents/catalog.ts)。通信层传入来源与真实回执。工具描述只写本身的能力、参数和副作用。跨工具交接使用 sessionId、taskId、文件 ID、主机路径等现有标识。不要为了新增一种能力，修改旧工具的描述或多写一套子 Agent 清单。

内置的笔记与手账沿用对应扩展的开关。主机可通过 `HeadlessMintBotPort.modules` 提供可信的 TypeScript 模块。每项 `MiBoModule` 有唯一 id、可选 title、defaultEnabled 和 capability，以及返回 SDK 工具的工厂。注册表在会话装配时发现工具，在执行时重新核对模块状态。凡使用账号、设备、工作区或其他受限对象的模块，仍在动作处验证其真实绑定。举例的插件实测见 [注册一次、多个会话调用](../main/services/mintbot-compaction-host.test.ts)。

公开调研、绑定项目、手账选区绘制和后台公开资料核查保留原任务的数据边界。它们可加载共享模块和内置技能，不能借此获取私人会话数据或绕过项目沙箱。群聊不进入个人对话。压缩、摘要和记忆整理使用各自的内部处理流程。

### 服务端代码入口

| 要改的行为 | 从哪里开始 |
| --- | --- |
| 工具注册与会话恢复 | [通用工具定义](../main/services/mibo-agents/tools.ts)处理参数和结果，[注册表](../main/services/mibo-agents/catalog.ts)装配工具，[加载设置](../main/services/mibo-agents/loading.ts)按 Pi 当前分支恢复已发现的工具 |
| 会话之间发消息 | [会话工具](../main/services/mibo-agents/dialogue-tools.ts)定义调用方式，[会话运行时](../main/services/mibo-agents/runtime.ts)负责投递，[平台私聊](../main/services/mibo-channels/conversation.ts)使用同一主会话 |
| 任务和交付 | [任务工具](../main/services/mibo-agents/task-tools.ts)记录进度，[任务查询](../main/services/mibo-task-read.ts)按执行轮次核对交付，界面和模型共用[任务与主题数据](../main/services/mibo-task-activity.ts) |
| 定时执行 | [定时投递](../main/services/mibo-scheduled-chat.ts)沿用计划创建时的目标，[主会话回复](../main/services/mibo-scheduled-reply.ts)处理执行回执 |
| 插件进程 | [执行器](../main/services/mibo-packages/runner.ts)管理调用和停止范围，[独立进程](../main/services/mibo-packages/worker.ts)负责启动、通信和退出，单独停止常驻服务会保留同一插件的独立 CLI 调用 |

### 自建工具与技能

- 单个工具沿用 `local_fn_` 命名空间。既有 steps 仅做文本计算。CLI 可用主机已有的解释器、可执行文件或随工具保存的脚本。多工具包用 `ext_` 前缀。注册与更新通过 Pi 工具入口生效，执行时复核安装、开关、绑定与授权。
- 内置技能在 `resources/prompts/mibo-skills/<目录>/SKILL.md`。本地技能在 MiBo 主机资料目录中的 `mintbot/skills/<目录>/SKILL.md`。正文前的 YAML 需要 name、description。引用的文本资料放在该目录的 `references/` 下，用相对路径按需读取。主机不扫描开发端的用户技能或项目技能。
- 会话索引、扩展状态和内部消息在当前 MiBo 代次的 `agents/index.sqlite`，对应日志为 `agents/<sessionId>.jsonl`。已有 `dialogues.sqlite` 和旧日志按原位置打开，避免同一地址出现两份历史。定时计划只在创建时选择会话，编辑不更改目标。任务事件沿用 [原任务账本](../main/services/mintbot-handoff.ts)，不自动把会话间的普通回复转为任务回报。
