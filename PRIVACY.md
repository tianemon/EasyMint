# Privacy & Data Handling / 隐私与数据处理

[English](#english) · [简体中文](#简体中文)

---

## English

EasyMint is a local-first desktop application. It has no account system, no telemetry, and no cloud
service operated by the project. However, EasyMint is an AI coding agent: to answer your request it
must send content to an AI provider **that you configure yourself**. This document states exactly
what leaves your machine, what stays local, what the agent is allowed to do, and how credentials are
stored.

### 1. What stays on your machine

| Location | Contents |
| --- | --- |
| `~/.easymint/` | App settings, project list, provider/model configuration, sessions, skills, logs, per-project runtimes |
| `<project>/.easymint/` | Project configuration, rule files, accumulated experience notes, task list |
| `<project>/` (your own files) | All project source code and assets |

Development chats and project files stay on your computer by default. With the optional MiBo assistant,
the host you choose stores its chats, memory, tasks, and provider configuration. Paired clients sync
MiBo chat history from that host and keep a local copy.

### 2. What leaves your machine

#### 2.1 AI provider (required — configured by you)

In development sessions, model calls go directly from your computer to the endpoint of the provider you selected
(Anthropic, OpenAI, DeepSeek, Google Gemini, OpenRouter, or a custom OpenAI/Anthropic-compatible
endpoint you enter). The project never proxies or relays these requests, and never receives a copy.

A request may include:

- your messages and the system prompts / agent templates in effect;
- **tool results** — this includes files the agent read, command output, search results and web pages it fetched;
- project context injected into the conversation, such as rule files, accumulated experience notes and skill text;
- **images** you attach or that tools return as model input, encoded as base64;
- ordinary request metadata (model name, token limits, etc.).

In other words: **whatever the agent reads in order to work may be transmitted to the provider.**
Which files and commands it may touch is governed by the permission mode (§4). Some providers offer
an "account login" (browser OAuth) flow; in that case the authorization happens in your browser with
that provider directly.

If you configure an image model for image generation or editing, its provider receives the image
prompt and any reference images supplied to that tool.

#### 2.2 Web search & page fetching (optional)

When you configure a search key, EasyMint sends search queries to the selected service at
`api.tavily.com`, `api.deepseek.com`, `qianfan.baidubce.com` (Baidu Qianfan), or
`open.feedcoopapi.com` (Doubao). Page extraction is configured independently and sends target URLs
to the selected extraction service (Tavily, DeepSeek, or Doubao). Search results and extracted page contents
enter the model context.

If Tavily extraction fails in a development chat, the app may fetch the page directly from your computer.
The target site can then see your IP address.

#### 2.3 MCP servers (optional — configured by you)

If you add Model Context Protocol servers, tool calls are sent to those servers, and their results
enter the model context. Their parameters come from the conversation and may contain file contents.

#### 2.4 Update check & downloads (automatic)

The packaged application periodically contacts GitHub Releases (via `electron-updater`) to check for
a new version and, when one exists, downloads it. This is the only recurring outbound request that
does not originate from the conversation. Installing a skill from a URL also fetches that repository
from GitHub/GitLab/Gitee.

When the agent's built-in file-search tools run on a machine without `ripgrep`/`fd`, those binaries
are downloaded from GitHub Releases.

#### 2.5 Local-network connections (optional)

Mobile access to desktop development sessions and local-network project transfers connect directly over the local network, without a project-operated relay. Payloads are encrypted with
P-256 ECDH + AES-256-GCM; the desktop side does not send project absolute paths or API keys to the
phone.

#### 2.6 Sandboxed commands

Commands run in the sandbox use your real toolchain (npm, pip, cargo, git, …) and therefore reach
whatever package registries your project needs. Outbound network access is restricted by a
domain allow-list in the standard permission mode.

#### 2.7 MiBo host and paired devices (optional)

Remote access for a locally hosted MiBo is off by default. If enabled, the Mac consults the community directory at info.qtet.cn and the paired endpoints use EasyTier for peer discovery, direct connectivity and free relay fallback. The directory, discovery services and relays can observe network metadata such as IP addresses, traffic volume or connection times. MiBo requests remain TLS-encrypted to your Mac. A separate network secret is stored with the host pairing database and in Android secure storage. Your devices are not offered as relays for other networks. Turning off remote access closes the host tunnels. Removing a paired device revokes its credential and removes its host-side remote network key.

When MiBo runs on another computer or server, messages and attachments you send go to that host.
MiBo's model requests are made from the host to its configured provider. If you choose to reuse a
local provider, its settings and API key are copied to the host. Paired computers have separate controls for registered projects and computer operations. Enabling computer operations lets MiBo run sandboxed commands on that computer; those commands can read ordinary files and environment variables beyond the directories allowed for sending files back to chat.
The Android app connects to the selected MiBo host after pairing; it does not route its MiBo chats through
the desktop computer. Files you choose to download for preview may be cached on your phone.

The selected MiBo host stores notes, journals, revisions and related files. Paired personal clients keep local copies for offline editing and fetch file contents on demand. Clearing chat history keeps this library. While the Notes extension is enabled, MiBo can use the configured model to read and edit all notes outside the trash. Text you explicitly submit goes to the chosen chat or schedule. A journal drawing request sends the selected annotations, layout and colors to the text model, along with page text if selected.

When you connect a messaging platform, messages and supported attachments delivered by that platform can reach your MiBo host. Owner direct messages can share your private MiBo context; groups have separate histories. If you enable forwarding, matching group messages may appear in your private conversation. Enabling model-decided replies can send ordinary group messages to your configured model provider even when MiBo does not reply in the group.

#### 2.8 MiBo voice calls (optional)

The calling device sends and receives call audio directly with the configured voice provider. The MiBo
host does not relay call audio or receive the device's voice API key. The host may receive written task
requests, voice transcripts and call records to support chat and task continuity. Its text model is configured separately.

### 3. What EasyMint does NOT do

- No telemetry, analytics or crash reporting is sent anywhere.
- No account, sign-in, or storage hosted by the EasyMint project.
- No advertising or data sale — the project has no server that could do so.

### 4. Agent capabilities and permission modes

The agent can **read and modify files in your project** and **execute shell commands** — that is what
makes it a coding agent. Scope is controlled by a three-tier permission mode, switchable per session
in the chat input:

| Mode | File access | Command execution | Network |
| --- | --- | --- | --- |
| **Read-only** | Read most project content; highly sensitive credentials are refused even to read | Not allowed | Not allowed |
| **Standard** (default) | Writes confined to the project workspace, its dedicated runtime area and the system temp dir; OS-level kernel sandbox (macOS Seatbelt / Linux bubblewrap / Windows sandbox account) | Allowed, inside the kernel sandbox, with environment redirection | Domain allow-list |
| **Full access** | No restriction | Allowed, unsandboxed, in your real environment | Unrestricted |

System-critical locations, privilege escalation (`sudo`/`doas`), system-service changes and
persistence mechanisms that execute code automatically are refused in all three modes. Full access
relies on pre-execution checks only and is not a hard isolation boundary; switching to it requires a
one-time risk confirmation. See the "Permissions & security" section of the README for details.

### 5. Credential storage

- **AI provider API keys and account (OAuth) tokens** — stored in plain text under `~/.easymint/`
  (`em-settings.json`, `agent/auth.json`). This is a deliberate choice, consistent with most
  comparable developer tools (`.npmrc`, `git-credentials`, `~/.aws/credentials`,
  VS Code `settings.json`): OS keychain encryption primarily protects a file that has *left* the
  machine, while any local process running as your user can decrypt it anyway.
- **Desktop MiBo voice API keys** — saved in an unencrypted local settings file. They are not sent
  to the paired MiBo host. After upgrading from a version that used OS-backed storage, enter the
  voice key again in MiBo settings.
- **MCP OAuth credentials** — encrypted with Electron `safeStorage` (Windows DPAPI / macOS Keychain /
  Linux libsecret) in `~/.easymint/mcp-oauth.json`. On the rare Linux setups without an available
  keyring, storage falls back to plain text and a warning is logged.

Practical implication: **keep `~/.easymint/` private.** Anyone who can read that directory can read
your provider credentials, and agent-read credentials end up in the model context — which is why the
read-only and standard modes refuse to read well-known credential files at all.

### 6. Your controls

- Choose the provider, endpoint and model — or use a local/self-hosted OpenAI-compatible endpoint so
  that no data leaves your machine.
- Clear an API key to disable the corresponding ability (web search, vision) entirely.
- Switch to read-only mode to keep the agent from writing, executing or reaching the network.
- Delete `~/.easymint/` and `<project>/.easymint/` to remove all local application data.
- EasyMint is MIT-licensed — the network behaviour described here can be verified in the source.

### 7. Contact

Questions or corrections: open an issue at
<https://github.com/tianemon/EasyMint/issues>.

---

## 简体中文

EasyMint 是**本地优先**的桌面应用：没有账号体系、没有遥测、没有项目方运营的云服务。但它是一个 AI
编程 Agent——为了回答你的请求，**它必须把你配置的 AI 供应商能读懂的内容发给那家供应商**。本文说明
哪些数据会离开本机、哪些留在本机、Agent 被允许做什么，以及凭据是怎么存的。

### 1. 留在本机的数据

| 位置 | 内容 |
| --- | --- |
| `~/.easymint/` | 应用设置、项目列表、供应商与模型配置、会话、skill、日志、项目专属运行区 |
| `<项目>/.easymint/` | 项目配置、规则文件、经验沉淀、任务清单 |
| `<项目>/`（你自己的文件） | 全部项目源码与资源 |

开发会话和项目文件默认留在本机。启用 MiBo 后，你选定的主机保存它的聊天、记忆、任务和供应商配置。已配对的客户端从主机同步 MiBo 聊天历史，并保留本地副本。

### 2. 会离开本机的数据

#### 2.1 AI 供应商（必需，由你配置）

每次模型调用都由本机**直连**你选定的供应商端点（Anthropic、OpenAI、DeepSeek、Google Gemini、
OpenRouter，或你自己填的 OpenAI / Anthropic 兼容接口）。项目方不代理、不中转、也拿不到副本。

一次请求可能包含：

- 你发的消息，以及生效中的系统提示词 / Agent 模板；
- **工具的执行结果**——包括 Agent 读到的文件内容、命令输出、检索到的资料与抓回的网页正文；
- 注入会话的项目上下文，如规则文件、经验沉淀与 skill 文本；
- 你附加的图片、或工具返回给模型的图片（以 base64 编码）；
- 常规请求元数据（模型名、token 上限等）。

换言之：**Agent 为了干活而读到的内容，都可能被发送给供应商。** 它能碰哪些文件、能不能执行命令，
由权限模式约束（见 §4）。部分供应商提供「账号登录」（浏览器 OAuth），授权过程在你的浏览器与该
供应商之间直接完成。

如果你配置了图像模型并用于生成或编辑图片，图像提示词和提供给工具的参考图片会发送给该图像模型的供应商。

#### 2.2 联网搜索与网页抓取（可选）

配置搜索 Key 后，搜索词会发送给选定的服务，即 `api.tavily.com`、`api.deepseek.com`、
`qianfan.baidubce.com`（百度千帆）或 `open.feedcoopapi.com`（火山豆包）。网页正文抓取独立配置，
目标 URL 发给所选的抓取服务（Tavily、DeepSeek 或火山豆包）。搜索结果与网页正文会进入模型上下文。

普通开发会话中，Tavily 抓取失败时 EasyMint 可能从本机直接访问目标网页，此时目标站点可以看到你的 IP 地址。

#### 2.3 MCP 服务器（可选，由你配置）

若你添加了 MCP 服务器，工具调用会发往这些服务器，其结果进入模型上下文；调用参数来自对话内容，
可能包含文件正文。

#### 2.4 版本更新检查与下载（自动）

安装版会周期性访问 GitHub Releases（`electron-updater`）检查新版本并在有更新时下载——这是唯一
**不来自对话**的周期性外部请求。从 URL 安装 skill 时，也会从 GitHub / GitLab / Gitee 拉取该仓库。

内置的文件搜索工具在缺少 `ripgrep`/`fd` 的机器上，会从 GitHub Releases 下载对应二进制。

#### 2.5 局域网连接（可选）

手机访问桌面开发会话和局域网项目迁移使用局域网直连，不经项目方中转；载荷用 P-256 ECDH +
AES-256-GCM 加密，电脑不会把项目绝对路径或 API 密钥发给手机。

#### 2.6 沙盒内执行的命令

沙盒里的命令用的是你真实的工具链（npm、pip、cargo、git……），因而会访问项目所需的软件源；
标准模式下的出网按**域名白名单**放行。

#### 2.7 MiBo 主机与配对设备（可选）

本机托管的「远程访问」默认关闭。开启后 Mac 会访问 info.qtet.cn 社区节点目录，配对设备通过 EasyTier 发现彼此、尝试直连，必要时使用免费中继。目录、网络发现服务和中继可能获知 IP 地址、流量规模或通信时间等网络信息。MiBo 请求通过 TLS 加密到你的 Mac。每台手机的独立网络密钥保存在主机配对数据库和 Android 安全存储中。设备不为其他网络转发流量。关闭远程访问会关闭主机隧道，解除设备配对会撤销凭证并清除主机侧对应的网络密钥。

笔记、手账、修订和关联文件保存在所选 MiBo 主机。个人配对客户端会保存离线编辑副本，按需下载文件原件。清空聊天后，笔记和手账仍会保留。启用笔记扩展后，MiBo 可通过配置的模型查阅和修改回收站外的所有笔记。主动提交的文字按选择进入私聊或定时计划。请 MiBo 绘制手账时，文字模型会收到所选留言、页面布局和配色，勾选附上纸面文字后也会收到对应文字。

MiBo 运行在另一台电脑或服务器上时，你发送的消息与附件会到达该主机。MiBo 由主机向配置的供应商发起模型请求。选择复用本机供应商时，其配置和 API Key 会复制到主机。配对电脑分别授权「操作项目」和「操作电脑」。开启「操作电脑」后，MiBo 能在这台电脑上运行沙盒命令；命令可读取环境变量和普通文件，不限于允许传回聊天的文件目录。Android 完成配对后连接所选 MiBo 主机，MiBo 聊天不经过桌面电脑转发。用户点开下载的预览文件可能缓存在手机上。

连接消息平台后，该平台投递的消息和支持的附件可到达 MiBo 主机。已绑定本人的私聊可接续私人主会话，各群使用独立上下文。开启转发后，符合规则的群消息可进入私人主会话。开启自主接话后，即使没有在群里回复，普通群消息也可能已发送给配置的模型供应商。

#### 2.8 MiBo 语音通话（可选）

通话设备直接与所配置的语音供应商收发音频。MiBo 主机不转发通话音频，也不接收设备上的语音 API Key。为接续文字对话和任务，主机可能接收文字任务、通话转写与通话记录；主机使用独立配置的文字模型。

### 3. EasyMint 不做的事

- 不上报遥测、统计或崩溃信息；
- 项目方不提供账号、登录或托管存储；
- 不做广告、不卖数据——项目方没有能这么做的服务器。

### 4. Agent 能力与权限模式

Agent 能**读写你项目里的文件**、能**执行 shell 命令**——这是它作为编程 Agent 的基本能力。范围由
**三档权限模式**约束，可在聊天输入区按会话切换：

| 模式 | 文件访问 | 命令执行 | 网络 |
| --- | --- | --- | --- |
| **只读** | 可读普通项目内容；高敏凭据连读都被拒 | 不允许 | 不允许 |
| **标准**（默认） | 写入限定在项目工作区、项目专属运行区与系统临时目录；叠加内核沙盒（macOS Seatbelt / Linux bubblewrap / Windows 沙盒账户） | 允许，在沙盒内执行，环境被重定向 | 域名白名单 |
| **完全访问** | 不限定 | 允许，不套沙盒，用你的真实环境 | 不限定 |

系统核心位置、提权（`sudo`/`doas`）、系统服务变更，以及会自动执行代码的持久化配置，**三档一律拒绝**。
完全访问只靠执行前判定兜底、不是强隔离边界，切换前有一次风险确认。细节见 README「权限与安全」一节。

### 5. 凭据存储

- **AI 供应商的 API Key 与账号（OAuth）凭据**——以**明文**存放在 `~/.easymint/`
  （`em-settings.json`、`agent/auth.json`）。这是有意选择，与多数同类开发工具一致
  （`.npmrc`、`git-credentials`、`~/.aws/credentials`、VS Code `settings.json`）：系统钥匙串加密
  主要防的是「文件离开本机」，而本机同用户下的进程本来就能解密它。
- **桌面 MiBo 语音 API Key**——保存在本机未加密的配置文件中，不同步给配对的 MiBo 主机。
  从使用系统加密存储的旧版升级后，请在 MiBo 设置中重新填写语音 Key。
- **MCP 的 OAuth 凭据**——用 Electron `safeStorage`（Windows DPAPI / macOS 钥匙串 / Linux libsecret）
  加密后存于 `~/.easymint/mcp-oauth.json`；极少数没有可用钥匙串的 Linux 环境会降级为明文并打印告警。

实际含义：**请把 `~/.easymint/` 当成私密目录。** 能读该目录的人就能读走你的供应商凭据；而 Agent 读到的
凭据会进入模型上下文——这正是只读与标准模式**直接拒绝读取**已知凭据文件的原因。

### 6. 你可以怎么控制

- 自选供应商、端点与模型；也可以填本地 / 自建 OpenAI 兼容端点，让数据不出本机。
- 清空某个 Key 即彻底停用对应能力（联网搜索、视觉识图）。
- 切到只读模式，Agent 就无法写文件、执行命令或联网。
- 删除 `~/.easymint/` 与 `<项目>/.easymint/` 即清除全部本地应用数据。
- 本项目以 MIT 开源——上面描述的联网行为都可以在源码里核对。

### 7. 联系方式

问题或更正：到 <https://github.com/tianemon/EasyMint/issues> 提 issue。
