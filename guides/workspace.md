# EasyMint 工作台使用指南

[返回项目首页](../README.md) · [English](workspace.en.md)

## 安装与更新

- 从 [GitHub Releases](https://github.com/tianemon/EasyMint/releases/latest) 下载。macOS 使用 Apple 芯片版 DMG；Windows x64 可选安装版或 ZIP；Linux x64 提供 AppImage、DEB 和 TAR.GZ。
- **macOS**：安装包未签名及公证。确认从官方发行页下载，把应用拖到「应用程序」；拦截后在「系统设置 → 隐私与安全性」选择「仍要打开」。手动下载新版后可能需要重新放行。
- **Windows**：确认下载来源后，如遇 SmartScreen，可选「更多信息 → 仍要运行」。ZIP 免安装版请另行下载并解压新版。
- **Linux**：AppImage 首次运行前需要执行 `chmod +x`。收到更新提示后，从发布页下载安装包。
- 安装好后按引导配置模型供应商。Windows 若遇到命令环境问题，先用「设置 → 环境检测」核对 PowerShell、Node.js、npm 和 Git；Git Bash 兼容组件按需准备。

## 项目、原型和协作

新建项目时可以直接描述想法、用引导表单确认基本信息 / 功能 / 界面风格 / 交付方式，或打开已有目录。需要明确界面方向时，先用可点击原型确认，再开始实现。静态原型链接只在本机、EasyMint 运行期间可用，不是公开部署地址。

Mint 可把实现、验收或调查分别委派给子智能体。在项目聊天右上角打开子智能体列表，可查看记录、继续提问并附上文件。旧版 Builder、Evaluator 和 Research 的记录仍能打开；要接着做，请从原项目主会话重新委派。查看每轮代码差异，打开聊天里的文件、流程图和 HTML 产物，再继续迭代。支持多窗口、多会话、归档、项目文件浏览、项目与会话迁移，以及把重要消息钉成可折叠的便签。可以在对话中让 Mint 运行项目脚本。点击输入框里的后台命令胶囊可查看输出或停止命令。

开发会话和 MiBo 都能创建一次性或重复提醒，也可定时唤醒原开发会话继续执行。开发会话可使用 DeepSeek 语音转写、提示词优化和消息队列；排队消息可以提前发送、撤回编辑或删除。

## 模型、语音和联网

- **模型供应商**：在「设置 → 模型」选择内置供应商，或配置 OpenAI / Anthropic 兼容接口。按供应商的要求用 API Key 或授权登录。OpenAI API Key 和 Codex 账号授权是不同的配置。图片理解需要支持图片输入的模型；也可为视觉能力单独配置模型。
- **MiBo 模型**：在 MiBo 的设置中配置宿主使用的供应商、模型和思考等级。选择复用本机供应商时，API Key 会复制到 MiBo 主机的独立配置，详见[隐私说明](../PRIVACY.md)。
- **图像与自动模型**：可在设置中配置原生图像模型、规划和执行模型。图像调用可能单独计费。启用规划 / 执行组合后，可选择 `easymint-auto`；切换模型可能影响缓存命中。
- **联网搜索与网页抓取**：在「设置 → 模型 → 模型能力增强 → 联网能力」分别配置搜索和抓取。搜索可用 Tavily、DeepSeek、百度千帆和火山豆包；抓取可选 Tavily、DeepSeek 或火山豆包，也可以关闭。费用和免费额度以供应商为准： [Tavily](https://docs.tavily.com/documentation/api-credits) · [DeepSeek](https://api-docs.deepseek.com/zh-cn/guides/search/) · [百度千帆](https://cloud.baidu.com/doc/qianfan-api/s/Jmwbl4qxs) · [火山豆包](https://docs.volcengine.com/docs/networked-search/networked-search?lang=zh)。

## Skills、MCP 与记忆

- EasyMint 可发现 Claude Code、Codex 和项目级的 Agent Skills。项目内同名技能优先，技能列表可看来源。安装技能只拷贝技能文件，不执行仓库内脚本；仍应检查技能的来源和指令。
- 可接入 MCP 工具。原生 Pi 扩展是进程内代码，仅在用户明确授权的完全访问会话中加载，不受普通工具沙盒保护。
- 可让 Mint 记住、更正或忘记信息；全局记忆以 Markdown 保存，项目记忆按项目保存。MiBo 有独立的记忆和后台跟进设置。

## 权限与执行环境

| 模式 | 适用场景 |
| --- | --- |
| 只读 | 查看允许读取的项目内容；不执行命令、不写入、不联网 |
| 标准 | 日常开发；限制写入范围，使用项目专属运行目录和联网规则。在受支持的系统上，命令使用系统沙盒 |
| 完全访问 | 需要本机环境和登录态；不使用系统沙盒，切换前需确认 |

macOS 使用 Seatbelt，Linux 使用 bubblewrap，受支持的 Windows 系统使用 MXC。专属运行目录位于 `~/.easymint/runtimes/`。标准模式存在特定兼容例外；完全访问不是强隔离。

项目文件保存在项目目录，项目配置和待办在 `.easymint/`，应用会话、设置和开发会话供应商凭据在 `~/.easymint/`。开发会话的供应商凭据以明文保存；MCP OAuth 优先使用系统安全存储。关于模型调用和自托管 MiBo 的数据边界见[隐私与数据处理](../PRIVACY.md)。

## 手机端与浏览器连接

手机端有两条连接，配对和用途不同。

- **项目与开发会话**：手机和电脑在同一局域网，桌面 EasyMint 保持运行。用桌面「工具箱 → 连接手机」的二维码配对，核对六位数字并在电脑上确认。之后可浏览项目和会话、发消息或查看进度。
- **MiBo 聊天**：先连好桌面端，再扫桌面 MiBo「设置 → 设备」里的「手机扫码连接」码，在电脑上点「允许」。Android 拿到配对信息后直连所选 MiBo 主机。私有云 MiBo 已配对且地址可达时，桌面电脑关机也能聊、查服务器上的资料或收结果；要访问该电脑上的项目或文件，电脑仍须在线且授权。
- **手机浏览器**：启用桌面端设置中的「手机浏览器访问」，用对应的独立二维码配对。

[下载 Android APK](https://github.com/tianemon/EasyMintMobile/releases/latest) · [MiBo 手机配对指南](../resources/mibo/README.md#android-连接-mibo)。iOS 暂无公开安装包。

## 本地开发

需要 Node.js 22.19.0 或更新版本。Windows 源码开发需准备运行环境资源：`node scripts/prepare-windows-runtime.cjs --arch x64`（ARM64 使用 `--arch arm64`）；打包会自动准备对应资源。

```bash
git clone https://github.com/tianemon/EasyMint.git
cd EasyMint
node scripts/install-deps.cjs
npm run dev
npm run lint
npm run build
```

按锁文件安装可运行 `node scripts/install-deps.cjs ci`，脚本保留已有的 `ELECTRON_MIRROR` 设置。[更新日志](../CHANGELOG.md)
