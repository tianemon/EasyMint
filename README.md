[English](README.en.md)

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/appicon-dark.png" />
    <img src="assets/appicon-light.png" width="128" alt="EasyMint" />
  </picture>
</p>

<h1 align="center">EasyMint</h1>

<p align="center">
  <strong>从想法、原型到交付的开源 AI 编程工作台。</strong>
</p>

<p align="center">
  <a href="https://github.com/tianemon/EasyMint/releases"><img src="https://img.shields.io/github/v/release/tianemon/EasyMint?style=flat-square&color=16a34a" alt="Version" /></a>
  <img src="https://img.shields.io/badge/Pi%20Coding%20Agent-1.8.0-blue?style=flat-square" alt="Pi Coding Agent" />
  <img src="https://img.shields.io/badge/license-MIT-green?style=flat-square" alt="License" />
</p>

<p align="center">
  <a href="https://github.com/tianemon/EasyMint">GitHub</a> ·
  <a href="https://gitee.com/tianemon/easymint">Gitee</a>
</p>

---

## 定位

说出你想做什么，与 Mint 一起明确功能，在同一个桌面工作台里推进设计、开发与验收。需要原型的界面项目，可以先选择视觉方向、试用可交互页面，再确认正式实现。

EasyMint 内置 [Pi Coding Agent](https://github.com/earendil-works/pi) 编程引擎，支持 macOS、Windows 和 Linux：新手可以通过项目引导逐步推进，开发者可以把它作为日常的多 Agent 编程工作台。

![EasyMint 启动后的首页：左侧项目与会话，中间是「开始创造」和输入框](assets/screenshots/site-00-hero.webp)

*在项目会话中先阅读交付结论，需要时展开思考与工具过程。截图暂用中文界面，应用同时支持英文。*

## 设计理念：先让想法成为可以讨论的项目

许多软件的起点并不是一份完整需求，而是一句模糊的判断：某个流程太麻烦，某个工具还缺一块，或者想为自己做一个小产品。真正开始之后，问题才逐渐出现——功能应该怎样拆分，原型、开发与验收是什么关系，又该怎样把要求讲给 AI，才能得到可用的结果。

EasyMint 不假设用户已经掌握这些。四步项目定义把“想做什么”展开为可以逐项选择、逐项修改的约束：基本信息确定范围，功能清单帮助拆分能力，视觉方向把审美偏好变成可比较的页面，交付偏好则明确完成度、部署方式、AI 能力与成本边界。用户不需要先学会编写提示词，也不需要先理解项目结构；先对眼前的选择做出判断即可。

项目开始后，Mint 在实现、解释和复盘之间推进协作。用户会看到需求如何变成任务，任务如何变成原型与代码，哪些约束影响了结果，以及下一轮修改可以怎样表达。EasyMint 的目标不是让人跳过学习，而是让第一个项目能够开始，并在真实协作中逐步建立对软件周期与 AI 沟通方式的理解。

## 快速开始

前往 [GitHub Releases](https://github.com/tianemon/EasyMint/releases) 下载安装包（安装包均超过 Gitee 单附件 100 MB 上限，二进制只从 GitHub Releases 发布；Gitee 仓库为代码镜像）：

| 平台 | 下载格式 |
|---|---|
| macOS · Apple Silicon | `.dmg` |
| Windows · x64 | `.exe` 安装版或 `.zip` 免安装版 |
| Linux · x64 | `.AppImage`、`.deb` 或 `.tar.gz` |

### macOS 首次打开

安装包没有 Apple 开发者签名、无法公证，所以系统会拦一次：弹窗显示「未打开“EasyMint”——Apple 无法验证“EasyMint”是否包含可能危害 Mac 安全或泄漏隐私的恶意软件」，按钮只有「完成」和「移到废纸篓」。

macOS 15 起右键「打开」不再能绕过，用下面任一种放行（只需一次）。

**方式一：终端命令（最快）**

```bash
sudo xattr -rd com.apple.quarantine /Applications/EasyMint.app
```

输入开机密码（输入时屏幕不显示字符）后回车，再双击即可打开。这条命令只清除这一个 app 的隔离标记，不修改系统安全设置，也不影响其他应用。

**方式二：系统设置里允许**

1. 在拦截弹窗里点「完成」，不要点「移到废纸篓」
2. 打开「系统设置 → 隐私与安全性」
3. 向下滚动到「安全性」区域，会看到「已阻止“EasyMint”以保护 Mac」
4. 点「仍要打开」，输入密码或用 Touch ID 确认
5. 再双击一次 EasyMint，这次弹窗里会出现「打开」按钮，点它

**每次手动下载新安装包都要再放行一次**：新下载的 dmg 会重新带上隔离标记。应用内自动更新不受影响（不经过浏览器，不会带隔离标记）。卸载旧版不会删除项目、会话或设置——它们都在 `~/.easymint/`。

Windows 若出现 SmartScreen 提示，点「更多信息」→「仍要运行」；Linux 的 AppImage 需要先 `chmod +x`。

Windows ZIP 免安装版更新时请下载并解压新版。Linux 可从「关于」打开发行页并手动下载安装包。

Windows 默认使用系统 PowerShell，安装包自带 Node.js、npm 和 Git。标准模式使用 MXC 系统隔离，「设置 → 环境检测」会实际运行命令验证工具链。运行面板在标准模式下执行。有 npm 锁文件且本地依赖缺失时，点击运行会先安装项目依赖，日志与取消入口在同一个窗口。预览可直接在宿主浏览器打开，标准模式也允许沙箱访问宿主的本机回环服务。Git Bash 兼容组件按需下载，可在环境检测中准备。显式 Git Bash 命令及依赖 `sh` 的脚本需要支持它们的执行环境。

版本变化与兼容说明见 [更新日志](CHANGELOG.md)。

1. **配置 AI 供应商**：按首次设置引导，使用供应商支持的 API Key 或账号授权。EasyMint 自身无需注册账号，模型调用按供应商规则计费，详见下方「AI 供应商」。
2. **创建或打开项目**：直接对话描述想法、使用四步表单，或导入已有目录。表单依次填写基本信息、功能清单、UI 风格与交付方式。
3. **试用产出**：需要原型的界面项目先打开页面、讨论调整，再确认正式实现；简单任务可以直接推进，引导深度随项目范围调整。
4. **继续开发与迭代**：Mint 亲自实现或委派适合独立完成的工作。查看结果，通过运行面板使用已配置的项目脚本，再提出下一项修改。

静态原型链接**仅供本机访问，在 EasyMint 运行期间有效**，不等同于公开部署地址。需要构建工具或后端的应用使用各自的开发服务。

## 核心特性

- **项目引导与视觉方向**——从对话或四步表单开始，在完整页面中预览网页与移动端风格，也可补充自己的设计描述
- **可交互原型**——先试用页面，再确认实现；静态 HTML 提供可点击的本地预览链接，无需单独配置服务器
- **多 Agent 分工**——Mint 协调需求与任务，Builder、Evaluator 和自定义角色按需执行或审查。新建会话时可组合 UI 设计、领域引导和自定义模式
- **会话工作台**——多 Tab、多窗口、归档恢复、历史输入检索与悬浮便签。关闭到托盘后，可选择恢复单个窗口
- **记忆**——用对话记住、更正或忘记重要内容，设置中查看 `MEMORY.md`，控制记忆和后台整理
- **任务、待办与运行脚本**——跟进开发任务和 Issue，收集后续想法；运行已配置的项目命令，查看端口状态与彩色日志。运行面板读取项目的 `.easymint/run.json`
- **模型与图像能力**——切换供应商或自定义兼容接口，使用支持识图的模型、生成图片素材，也可通过自动路由搭配规划与执行模型
- **Skills 与工具集成**——复用 Claude Code、Codex、GitHub Agent Skills 生态，连接 MCP 工具；原生 Pi 扩展需明确授权，并用于完全访问会话
- **本地数据与权限控制**——开发会话和项目文件默认留在本机，可选只读、标准或完全访问，也可通过局域网迁移项目与会话

## 1.8.0 主要更新

- **MiBo 助手**可以运行在本机 EasyMint、局域网服务器或云服务器上。已配对设备共享 MiBo 对话，消息送达主机后短暂显示「已读」。可以在 MiBo 中安排后台任务、按主题回看进展，也可授权它管理指定设备上的项目。
- **定时任务**支持一次或重复提醒，也能在指定时间唤醒原会话执行任务。可以由开发会话或 MiBo 创建，并在界面中查看和管理。
- **聊天输入**支持 DeepSeek 语音转写、提示词优化、草稿自动保存和消息排队。发送的图片和文件可展开预览。
- **交付与记忆**支持在聊天中查看流程图、交互式 HTML 和回合文件变更。记忆使用可查看的 Markdown，MiBo 有独立的记忆与后台关注设置。
- **联网工具**新增百度千帆和火山豆包搜索。搜索与正文抓取可以分别选择服务。

## 界面一览

八张实拍，按一次真实项目的推进顺序排下来：先理清要做什么，再挑风格、看原型，最后是任务、运行与留存。绿色框标出的，是这一步真正要看的位置。

|  |  |
|---|---|
| <img src="assets/screenshots/site-01-guide.webp" width="400" alt="新建项目第一步：项目名称、项目目录、用途与目标平台"><br>**01 · 想法还模糊？从几个选择开始**<br>用途、功能、风格、交付按顺序理清 | <img src="assets/screenshots/site-02-style.webp" width="400" alt="UI 风格选择：左侧风格列表，右侧完整页面预览"><br>**02 · 喜欢什么风格，看过再决定**<br>15 套风格都以完整页面呈现 |
| <img src="assets/screenshots/site-03-prototype.webp" width="400" alt="照片墙项目在浏览器中打开的可交互原型"><br>**03 · 先点开试试，再让想法落地**<br>先出可交互原型，本机就能试 | <img src="assets/screenshots/site-04-tasks.webp" width="400" alt="会话旁的任务面板，五条任务标记完成（绿色框标出）"><br>**04 · 做到哪了，不用一直追问**<br>任务逐项确认，进度摆在旁边 |
| <img src="assets/screenshots/site-05-run.webp" width="400" alt="运行面板中的本地预览、打开页面与更新素材脚本（绿色框标出）"><br>**05 · 写完之后，亲手运行看看**<br>启动、日志、打开页面都在这里 | <img src="assets/screenshots/site-06-agents.webp" width="400" alt="Mint、Mint-D、Builder 与 Evaluator 四个内置 Agent 模板"><br>**06 · 有人动手，也有人检查**<br>实现与验收分开，各司其职 |
| <img src="assets/screenshots/site-07-history.webp" width="400" alt="右侧历史输入抽屉，列出这个项目过去的指令与时间（绿色框标出）"><br>**07 · 之前怎么说的，随时找回来**<br>按时间排着历次指令与提问 | <img src="assets/screenshots/site-08-notes.webp" width="400" alt="把重要结论钉成悬浮便签，固定在会话旁边"><br>**08 · 重要的结论，留在手边**<br>重要内容钉成便签固定在旁边 |

## 项目如何开始：四步定义，然后进入协作

四步流程不是一张必须一次填完的问卷，而是把几个容易含糊的决策按依赖关系展开。每一步都提供可比较的选项，也允许补充自己的描述；用户先做选择，Mint 再在会话里继续澄清。

| 步骤 | 用户需要回答的问题 | 转换成的项目约束 |
|---|---|---|
| **Step 1 · 基本信息** | 这是什么项目，在什么场景使用，在哪些平台运行 | 项目名称、用途场景与目标平台 |
| **Step 2 · 功能** | 第一版需要完成哪些事情 | 可讨论、可拆解的功能清单，也可以由 Mint 给出建议 |
| **Step 3 · 视觉方向** | 希望它看起来和用起来是什么感觉 | 通过完整页面比较网页与移动端风格，或写下自己的设计方向 |
| **Step 4 · 交付方式** | 这一版做到什么程度，如何运行，成本边界在哪里 | 完整度、部署方式、AI 能力与预算约束 |

### Step 1–2：把模糊想法变成项目范围

从名称、用途和平台开始，再把“想做的东西”拆成一组具体功能。即使还说不清完整需求，也可以先选择接近的场景，并让 Mint 根据方向推荐功能，再逐项增删。

### Step 3：用页面而不是术语表达视觉偏好

风格选择不是一组抽象标签。每一种方向都以完整页面呈现，可以切换网页与移动端预览，也可以直接描述想要的感觉。用户不必掌握设计术语，也能判断“像不像我想要的东西”。

### Step 4：确认完成度与交付边界

最后一步把“能不能做”落到更具体的约束：这一版是完整版本、MVP 还是演示原型，运行在本地还是云端，是否需要接入 AI 能力，以及更适合充足、有限还是纯免费的技术预算。这些选择不会替代后续讨论，但能让第一次实现有明确的范围与取舍。

### 创建之后：从任务、原型到可运行项目

完成四步确认后，Mint 会把项目范围转成后续任务。界面项目可以先通过本地链接试用原型，再确认实现；开发过程中，任务进度与运行脚本始终在会话旁边。反复使用的命令可以收进运行面板，启动、停止与日志查看都不需要离开工作台。

<details>
<summary>更多工作台工具：Agent 模板、Skills、历史输入与内容便签</summary>

在设置中选择 Agent 职责，复用已有 Skills 与 MCP 集成；对话过程中，可以查找之前的输入，也可以把重要输出钉成悬浮便签。对应的界面见上面的「界面一览」。

</details>

## 本地数据与权限

EasyMint 自身**没有账号系统、遥测或项目方运营的云存储**。开发会话由本机请求模型。启用 MiBo 后，你选择的主机保存 MiBo 对话和供应商配置，并向该供应商发送请求。消息、Agent 读取的文件、命令输出与图片可能进入模型请求，供应商的隐私和数据保留政策随之适用。完整说明见中英双语的 [隐私与数据处理](PRIVACY.md)。

默认本地存储分为：

| 位置 | 内容 |
|---|---|
| 你的项目目录 | 源码、文档与生成的素材 |
| `<project>/.easymint/` | 项目配置与待办 |
| `~/.easymint/` | 应用设置、供应商凭据、会话、技能与项目运行区 |

供应商凭据以明文保存在本机；MCP OAuth 凭据优先使用系统安全存储，Linux 缺少可用钥匙串时会回退为明文。请妥善保管全局数据目录。

| 权限档位 | 适用操作 | 边界 |
|---|---|---|
| 只读 | 查看项目内容 | 仅允许已批准的读取工具，不执行命令、不写入、不联网 |
| 标准 · 默认 | 开发与运行检查 | 系统沙盒、独立项目运行区与网络白名单，按规则提供兼容豁免 |
| 完全访问 | 使用真实环境及本机登录态 | 不套系统沙盒，执行前检查提供尽力保护 |

<details>
<summary>权限执行、兼容豁免与 Pi 扩展边界</summary>

EasyMint 在**执行前判定**操作权限，标准档的命令同时运行在系统沙盒内。检查涉及以下三类边界：

Pi 扩展是用户明确授权的主进程代码，仅在**完全访问模式**的会话中加载。扩展初始化与事件处理不经过普通工具的内核沙盒；切回标准或只读后，当前回答可完成，扩展工具立即停用，会话在空闲时关闭并按新权限重建。

- **系统核心**——系统目录、原始设备，以及磁盘与安全机制本身（`csrutil`、`spctl`、`fdesetup` 等）：三档都拒绝
- **危险操作**——提权（`sudo` / `doas`）、系统服务变更，以及**会自动执行代码的持久化配置**（MCP 配置、开机自启目录、EasyMint 的模型与供应商设置）：三档都拒绝
- **普通资源**——只读档仅允许读取批准范围内的普通项目内容；标准档限定可写位置，并保护高敏凭据；完全访问放开普通工作区限制

三档的差别在**环境与强制方式**，不在能不能干活：

- **只读模式**——**普通项目内容读自由（敏感凭据除外），其余一律拒绝**：纯读工具采用白名单，未知工具默认拒绝；不执行命令、不写入文件或应用状态、不启用 MCP、不联网，SSH 私钥、云凭据和浏览器登录数据也不可读。代价是不能构建 / 测试 / 装依赖，**git 操作也不行**——它面向"只看不动"，不是日常开发档
- **标准模式（默认）**——`HOME`、`TMPDIR` 和 npm / pip / cargo 等缓存重定向到 `~/.easymint/runtimes/<项目标识>/` 下的项目专属运行区。macOS 使用 Seatbelt，Linux 使用 bubblewrap，支持的 Windows 系统使用 MXC。系统拦截越界写入和凭据读取，联网遵循允许列表。macOS 和 Linux 保留单命令兼容豁免，`open` 只接受单个 HTTP(S) URL，复合命令、管道、重定向和命令替换均不豁免。已在 ssh-agent 加载密钥的情况下可用它签名执行 `git push` / `fetch`。
- **完全访问**——用你的真实环境执行、**不套沙盒**：`gh`、`git push`、系统命令、打开浏览器与浏览器自动化（Playwright）都能用；切换前有一次性风险确认。系统核心、提权与持久化配置只由执行前判定尽力拦截，动态脚本没有强隔离保证
- **判定口径克制**——判定层只对确定目标的路径做提前判定，并拦截提权类命令；命令中的消息文本、正则与脚本内容不会被当成路径误判。它现在是**兜底**而非主防线：更早、更可读的拒绝理由由它给出，真正的强制在内核那层
- **状态一眼可见**——输入卡的盾形图标与配色随权限档位切换：只读（盾内锁）、标准（盾内勾）、完全访问（盾内感叹号 + 危险色）

</details>

## 工作台详细说明

<details>
<summary>Agent 分工与模板、项目工具、记忆和 Skills</summary>

### 多 Agent 协作

- **Mint（项目经理）**——需求理解、按需规划任务、Agent 调度与进度把控
- **Builder（编码）**——按任务实现代码、运行测试、修复问题，支持 TDD
- **Evaluator（验收）**——对照需求检查产出，不合格退回重做
- **子 Agent（通用委派）**——探索、审查、实现等类型化委派，回传摘要不占主上下文

任务进度在面板实时展示；角色任务指定对应模板，通用任务使用标准子 Agent，委派深度与类型受控。

### Agent 模板

在「设置 → Agent → 聊天对话 → 开发对话」可调整开发对话的人格和规则。开发对话与 MiBo 可按任务使用内置的 Builder、Evaluator 和资料调查角色。

启用全局助手后，打开 MiBo 并点击「让 Mint 帮我配置 MiBo」，即可选择本机启动、部署到服务器或连接已有主机。MiBo 的形象、模型、思考等级、人格和规则可在它自己的设置中调整。

### 项目管理

- 文件树 + Monaco 编辑器（语法高亮、智能提示）
- 多 Tab 会话、多窗口
- 项目重命名（会话数据自动迁移）/ 重新定位 / 导入已有目录
- Git 集成
- 跨设备项目迁移（文件与会话）

### 内容便签

AI 输出的重要内容可钉成悬浮便签固定在聊天区：一键钉住、可调大小、吸附成彩色贴纸、随会话持久化。

### 记忆

在对话中可以让 Mint 记住、更正或忘记重要内容。设置中可查看和编辑全局 `MEMORY.md`，并分别开启或关闭记忆与后台整理。项目记忆按项目保存，MiBo 的专属记忆可在 MiBo 设置中查看。

### Skill 生态

EasyMint 与主流 AI 编程工具的 skill 生态互通，已有的技能资产开箱即用：

- **自动发现**：Claude Code（`~/.claude/skills/`）、Codex（`~/.codex/skills/`）与 GitHub Agent Skills（项目 `.github/skills/`）目录下的标准 skill 自动出现在技能列表，只读发现、不改动原目录
- **项目级优先**：项目内 `.claude/skills/`、`.codex/skills/`、`.github/skills/` 下的 skill 自动可用，与全局同名时以项目内的为准（界面标注来源与被遮蔽状态）
- **粘贴即装**：把 GitHub 仓库链接或本地 skill 目录发给 Mint 即可安装到技能库（只拷贝文件，不执行仓库内脚本）
- **AI 管理区**：设置中开启「允许 AI 创建与管理 skill」后，Mint 可在会话中创建、更新、删除自有 skill，与手写 skill 物理隔离

</details>

## AI 供应商

内置 **Anthropic、OpenAI、OpenAI Codex、GitHub Copilot、OpenRouter、DeepSeek、智谱 GLM（Z.AI）、Kimi、MiniMax、Qwen、小米 MiMo、xAI、Google Gemini、OpenCode** 等主流平台预设，选中即可用；也支持自定义供应商（OpenAI / Anthropic 兼容协议）；可同时配置多个供应商并随时切换；**视觉模型独立配置**（图片理解、界面验证等场景可选专用模型）。

两种接入方式，按供应商二选一（部分供应商两种都支持，可在设置里切换）：

- **账号登录（浏览器授权）**——不用自备 API Key，在应用内点登录、浏览器里完成授权即可：**Anthropic**（订阅用量按 token 计费，不占套餐额度）、**OpenAI Codex**（用 ChatGPT Plus / Pro 订阅账号登录）、**GitHub Copilot**（订阅账号）、**OpenRouter**、**Kimi Coding**、**xAI**
- **API Key**——其余内置供应商（**OpenAI**、DeepSeek、智谱 GLM / Z.AI、MiniMax、Qwen、Google Gemini、小米 MiMo、OpenCode 等）与自定义供应商；密钥与账号凭据一样只存在本机，**以明文存放于 `~/.easymint/`**（与 `.npmrc`、`git-credentials`、`~/.aws/credentials` 同类做法；MCP OAuth 凭据优先使用系统安全存储，回退行为见隐私说明）——详见 [PRIVACY.md](PRIVACY.md)

> 某家供应商支持哪种接入方式，由内置引擎的能力声明决定——设置页的「认证方式」分段只在**两种都支持**的供应商上出现，只支持一种的不会给你一个填了也没用的输入框。**注意「OpenAI」与「OpenAI Codex」是两个独立预设**：前者是 OpenAI 官方 API（`api.openai.com`），只能填密钥；后者的接口对应 Codex 订阅（`chatgpt.com/backend-api`），只能账号登录。选哪个预设，决定你能用哪种方式接入。

## 联网搜索

在「设置 → 模型 → 模型能力增强 → 联网能力」或首次引导中，可以分别保存 Tavily、DeepSeek、百度千帆和火山豆包的 API Key，再选择一个网页搜索源。搜索配置独立于当前模型，聊天工具行会显示实际使用的搜索源。DeepSeek 可导入已有的官方模型 Key，按独立搜索与抓取接口计费。 [创建 Tavily Key](https://app.tavily.com/home) · [DeepSeek 接口文档](https://api-docs.deepseek.com/zh-cn/guides/search/)

网页正文抓取可单独选 Tavily、DeepSeek、火山豆包或关闭。豆包抓取复用上方保存的豆包搜索按量后付费 Key。首次升级时沿用旧版的服务选择。普通开发会话使用 Tavily 抓取失败时，可能从本机直接访问目标网址。 [豆包抓取接口](https://docs.volcengine.com/docs/networked-search/doubao-search-web-analysis-fetch?lang=zh) · [隐私说明](PRIVACY.md)

百度千帆标准网页搜索每月提供 1,500 次免费额度，按天发放。火山豆包 Custom、Global 和 Fetch 共用每月 500 次免费额度。超额后的调用按厂商账号设置处理，EasyMint 不会因超额自动停用，也不估算实时余额。 [百度搜索额度](https://cloud.baidu.com/doc/qianfan-api/s/Jmwbl4qxs) · [火山豆包搜索额度](https://docs.volcengine.com/docs/networked-search/networked-search?lang=zh) · [豆包抓取计费](https://docs.volcengine.com/docs/networked-search/web-parsing-product-billing?lang=zh) · [Tavily 额度说明](https://docs.tavily.com/documentation/api-credits)

清空某个服务的 Key 会停用依赖该 Key 的内置联网工具。已配置的 MCP 工具或 Agent 执行的命令可能具有各自的联网能力与权限要求。

## 视觉识别

查看图片或核对界面截图时，请在聊天中选择支持图片输入的模型。自定义模型可在模型配置中设置图片输入能力。

## 原生图像与自动模型

在「设置 → 模型 → 原生图像与自动模型」选择已配置供应商的图像模型，新建或重新打开会话后，即可让 Mint 生成或参考已有图片编辑素材。图片保存到项目内已有目录，聊天中的文件链接可打开预览；调用使用供应商凭据并产生图像 API 费用。

配置规划与执行模型后，可在规划供应商的模型列表选择 `easymint-auto`。每条新消息先使用规划模型，成功编辑文件后切到执行模型，重试保持原模型；回复显示实际调用模型。自动路由正在运行时，等本轮结束再修改配置。模型切换可能失去缓存或触发上下文整理，费用收益需结合实际任务评估。

## 手机端（App 与浏览器）

EasyMint 在**同一局域网内**提供手机与桌面端的连接。扫码配对后，手机端可浏览电脑上的项目并打开会话：发送消息、查看模型思考与工具调用过程、回答提问、查看后台任务与子 Agent 进度，并随消息附带图片与文档。进入尚未打开的项目时，桌面端会打开对应项目窗口。

连接旧版桌面端时，手机端会显示电脑上已打开的项目。

手机客户端仓库：[**tianemon/EasyMintMobile**](https://github.com/tianemon/EasyMintMobile)

- **安装**：到 [EasyMintMobile 的 Releases](https://github.com/tianemon/EasyMintMobile/releases) 下载 Android APK 安装（iOS 需要自行签名，该仓库里带本地打包脚本）
- **配对**：电脑端侧边栏底部的「工具箱」→「连接手机」生成二维码 → 手机扫码并核对六位数字 → 在电脑上确认

手机端只保存配对凭证，项目、会话与消息都留在电脑侧；两端通过 P-256 ECDH + AES-256-GCM 加密通道通信，电脑不会把项目绝对路径或 API 密钥发给手机。

### 手机浏览器访问

桌面端在「设置 → 手机浏览器访问」提供独立于手机 App 的浏览器通道。开启后，桌面端在局域网内托管静态页面；手机扫描「浏览器」二维码，核对六位验证码并在桌面端完成确认，浏览器随后可访问电脑上的项目与会话。两条通道相互独立，可同时连接。

静态页面默认监听 47779 端口，配对与数据传输经 47778 加密通道。页面适配 Android、HarmonyOS 与 iOS 浏览器，并允许添加到主屏幕。已配对设备在设置页集中管理，可改名与撤销。

## 界面语言

首次设置的欢迎页或「设置 → 通用 → 界面语言」可选择简体中文、English 或跟随系统。默认跟随系统：简体或繁体中文系统均显示简体中文，其他系统显示英文。已手动选择的界面语言会保留。

应用自有界面支持中英文，包括设置、项目创建与管理、聊天操作、权限与错误提示、环境检测、设备迁移和 HTML 原型编辑器。手动切换语言无需重启，并同步到其他应用窗口。

语言切换不改写历史聊天、用户名称、项目文件、内置提示词或原型模板内容；AI 回复继续跟随用户语言。第三方工具输出和原始诊断保留原文，系统自带控件遵循平台语言。

## 技术栈

| 层 | 技术 |
|----|------|
| 桌面框架 | Electron 43 |
| 前端 | React 19 + Vite + TypeScript 6 |
| UI | Tailwind CSS 4 + 自研组件 |
| 状态管理 | Zustand 5 |
| 代码编辑器 / 终端 | Monaco Editor / xterm.js |
| 插件生态 | Pi Extensions / Model Context Protocol SDK |
| AI 引擎 | Pi Coding Agent 1.8.0 |

## 本地开发

```bash
git clone https://gitee.com/tianemon/easymint.git   # 国内镜像
# 或 GitHub 主仓库：git clone https://github.com/tianemon/EasyMint.git
cd easymint
node scripts/install-deps.cjs
npm run dev          # Vite dev server + Electron
npm run build        # 生产构建
npm run lint         # ESLint + TypeScript 类型检查
```

Windows 源码开发时，先运行 `node scripts/prepare-windows-runtime.cjs --arch x64` 准备内置运行环境资源（ARM64 使用 `--arch arm64`）；Windows 打包会自动准备对应架构资源。

需要 Node.js 环境。安装脚本通过 `ELECTRON_MIRROR` 配置 Electron 下载镜像；已有环境变量会保留。锁文件安装可使用 `node scripts/install-deps.cjs ci`。

## 开发纪事

EasyMint 的开发本身就是一次「AI 编程」实践：项目约 99% 由 DeepSeek 模型完成（7 月起为最便宜的 flash 档），从 14 个文件的 shell 模板长成如今的桌面产品。

[**用最便宜的模型，做出专业级的桌面编程 Agent**](PROJECT_STORY.md)

## 合作与交流

- **企业合作 / 私有化部署 / 定制开发**：[811978297@qq.com](mailto:811978297@qq.com) · [th811978297@gmail.com](mailto:th811978297@gmail.com)
- **交流反馈群（QQ）**：730870205

问题反馈和功能建议欢迎[提交 issue](https://github.com/tianemon/EasyMint/issues)，也欢迎加入 QQ 群交流。企业合作、私有化部署、内网环境适配及定制开发，请通过邮件联系，并简要说明使用场景、团队规模与具体需求。
