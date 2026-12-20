[English](README.en.md)

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/appicon-dark.png?v=m-quarter" />
    <img src="assets/appicon-light.png?v=m-quarter" width="88" alt="EasyMint" />
  </picture>
</p>

<h1 align="center">EasyMint · MiBo</h1>

<p align="center">
  <a href="https://github.com/tianemon/EasyMint/releases/latest"><img src="https://img.shields.io/github/v/release/tianemon/EasyMint?label=EasyMint%20Desktop&amp;style=for-the-badge&amp;logo=github&amp;logoColor=white&amp;color=1F6FEB" alt="EasyMint desktop release" /></a>
  <a href="https://github.com/tianemon/EasyMintMobile/releases/latest"><img src="https://img.shields.io/github/v/release/tianemon/EasyMintMobile?label=Android&amp;style=for-the-badge&amp;logo=android&amp;logoColor=white&amp;color=237A53" alt="EasyMint Android release" /></a>
  <a href="resources/mibo/README.md"><img src="https://img.shields.io/badge/MiBo%20Host-0.2.1-8250DF?style=for-the-badge" alt="MiBo Host 0.2.1" /></a>
</p>

<p align="center">
  <a href="https://github.com/earendil-works/pi/releases/tag/v1.10.0"><img src="https://img.shields.io/badge/Pi%20SDK-1.10.0-AC5A27?style=flat" alt="Pi SDK 1.10.0" /></a>
  <a href="https://github.com/electron/electron/releases/tag/v43.8.10"><img src="https://img.shields.io/badge/Electron-43.8.10-214267?style=flat&amp;logo=electron&amp;logoColor=9FEAF9" alt="Electron 43.8.10" /></a>
  <a href="https://react.dev/"><img src="https://img.shields.io/badge/React-19.3.0-147E9A?style=flat&amp;logo=react&amp;logoColor=61DAFB" alt="React 19.3.0" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-64748B?style=flat&amp;logo=opensourceinitiative&amp;logoColor=white" alt="MIT license" /></a>
</p>

<p align="center"><strong>基于 Pi 的开源 AI 编程工作台，内置可自部署的个人助手 MiBo。</strong></p>

<p align="center">
  <a href="https://tianemon.github.io/EasyMint/#tour"><strong>在线体验</strong></a> ·
  <a href="https://github.com/tianemon/EasyMint/releases/latest">下载桌面端</a> ·
  <a href="https://github.com/tianemon/EasyMintMobile/releases/latest">下载 Android</a> ·
  <a href="#部署-mibo">部署 MiBo</a>
</p>

## 使用场景

### 个人可以做什么

- **电脑关机后，让 MiBo 在云端继续做事。** 把资料和工具放在自己的服务器上，让 MiBo 定时检查项目，之后用手机查看结果。若要读取另一台电脑的文件，那台电脑仍需在线并授权。
- **一段对话，协调多台设备。** 让 MiBo 去已授权的 Windows 电脑查文件，或把开发任务交给对应项目的 Mint。任务在后台运行，结果回到发起任务的 MiBo 对话。
- **把验收项留在聊天窗口。** 桌面端的 Mint 和 MiBo 都可以把待验收内容钉成确认清单，逐项勾选，不必翻回原消息。

### 企业可以做什么

MiBo 可以部署在内网开发服务器上，让团队沿用自己的项目目录、模型和工具。需要接入现有测试或部署流程时，可以在自己的环境中定制，见[合作与交流](#合作与交流)。

多主机集群、企业级权限和部署编排属于后续方向，当前版本不包含这些能力。

## 功能与技术

- **跨设备取原文件。** MiBo 在已授权目录内查找，把原文件发回当前对话。文件卡先显示大小，点击后才下载或预览。
- **消息平台与群聊。** 绑定本人账号后，从个人微信、QQ 等平台私聊可以接续 MiBo 主会话。群聊使用独立上下文，可按群设置职责，并把符合规则的消息转给主会话。[平台接入](resources/prompts/mibo-handbook/channels.md) · [群聊设置](resources/prompts/mibo-handbook/groups.md)
- **桌面角色。** 换形象、打开动作轮盘，或让 MiBo 在对话中表演；也可先本机试演，再[安装自定义动作包](docs/mibo-pet-packs.md)。
- **后台派单与回报。** 把开发任务交给已授权设备上的项目，进度和结果回到发起任务的 MiBo 对话。
- **主动钉住。** 桌面端的 Mint 和 MiBo 可把待确认的回复或需要持续关注的报告钉在当前会话，不用翻聊天记录找。
- **确认清单。** 与普通钉住消息分开，可逐项勾选；桌面端收到最后一项的确认回执后，可自动把确认结果发回原对话。Android 的跨端待办是另一项能力。
- **全双工语音。** 配置自己的 OpenAI 或千问语音 API Key。即时应答、随时打断、自然附和和情绪反馈来自所选模型；支持的模型还可边聊边调用工具。WebRTC 负责传输音频，MiBo 主机的文字模型单独配置。[通话与数据处理](PRIVACY.md#28-mibo-语音通话可选)

## 在线体验

[打开官网互动工作台](https://tianemon.github.io/EasyMint/#tour)，无需安装、登录或填 API Key。可以实际点一遍创建项目、MiBo 配对与后台派单，也能查看代码差异、试用消息队列。演示使用示例数据，不会访问本机文件或真实设备。

### 你可以用EasyMint做什么？

从配置 DeepSeek 开始，在电脑上做一款叫「古法」的安卓应用。试用时发现分数被截掉了，截张图发给 MiBo。等修订版送到手机，再打开同一份示例报告核对。

[![观看新手引导 · 1 分 28 秒](docs/assets/gufa-guide.jpg)](https://tianemon.github.io/EasyMint/#demo-video)

[观看新手引导 · 1 分 28 秒](https://tianemon.github.io/EasyMint/#demo-video)

## 快速开始

1. 从 [GitHub Releases](https://github.com/tianemon/EasyMint/releases/latest) 下载桌面端。
2. 在首次引导里连接模型供应商，按供应商要求使用账号授权或 API Key。
3. 新建项目或打开已有目录，描述想做的事。需要先比设计时，先看原型，再开始实现。

| 平台 | 安装包 |
| --- | --- |
| macOS · Apple 芯片 | `.dmg` |
| Windows · x64 | `.exe` 安装版 / `.zip` 免安装版 |
| Linux · x64 | `.AppImage` / `.deb` / `.tar.gz` |

**macOS 首次安装：** macOS 会给从网上下载的应用加上隔离标记，首次打开时由 Gatekeeper 检查。当前安装包没有使用 Apple Developer ID 签名，也未通过 Apple 公证，因此 macOS 可能拦截启动。确认 DMG 来自上面的 GitHub 官方发行页，把 EasyMint 拖入「应用程序」。如果首次打开被拦截，在终端执行：

```bash
sudo xattr -rd com.apple.quarantine /Applications/EasyMint.app
```

这条命令会递归移除 `/Applications/EasyMint.app` 及其内部文件上的 `com.apple.quarantine` 下载隔离标记。执行后重新打开 EasyMint，通常就不会再因这个标记触发首次启动拦截。命令不会给应用补签名或补公证，也不会关闭 Gatekeeper 或影响其他应用。手动下载并替换新版后，如果再次被同样的提示拦住，需要重新执行。也可以在「系统设置 → 隐私与安全性」选择「仍要打开」。

Windows ZIP 免安装版和 Linux 需要手动更新；更多细节见[安装与更新](guides/workspace.md#安装与更新)。[Gitee](https://gitee.com/tianemon/easymint) 是代码镜像，安装包从 GitHub 发布。

<a name="agent-模板"></a>
## 部署 MiBo

- **在本机试用：** 打开 EasyMint 侧边栏的 MiBo，选择「让 Mint 帮我配置 MiBo」，按提示在本机启动。
- **长期使用：** 推荐部署到自己的轻量云服务器；也可用局域网主机。在配置流程中选择已有的 SSH 连接，按提示部署并连接。已部署的 MiBo 可用配对信息连接其他 EasyMint 客户端；管理设备上的项目需要该设备授权。

桌面安装包内含 MiBo 部署包。更新桌面不会自动更新已部署的独立主机；需要使用新版主机功能时，请同时更新主机。MiBo 使用独立的模型配置。EasyMint 和 MiBo 开源、不收应用订阅费，模型、云服务器或其他第三方服务各自计费。[服务端部署与运维说明](resources/mibo/README.md)

### 手机上使用

[已发布的手机端](https://github.com/tianemon/EasyMintMobile/releases/latest)可在同一局域网内配对桌面 EasyMint，查看和继续电脑上的项目会话。Android 直连自部署 MiBo 是另一条路径，目前属于预览，需要兼容的 Android 客户端和 MiBo 主机。正式可用的功能以各端发行说明为准。

## 本地数据与权限

开发项目文件和会话默认保存在本机，MiBo 的会话保存在你指定的主机。调用模型时，相关内容会发给所选供应商。开发会话可选择只读、标准或完全访问；完全访问不使用系统沙盒。[隐私与数据处理](PRIVACY.md) · [权限和环境说明](guides/workspace.md#权限与执行环境)

## 文档

- [工作台使用指南](guides/workspace.md)：模型、搜索、语音、Skills / MCP、手机连接、权限和安装说明
- [MiBo 服务端指南](resources/mibo/README.md)：手动部署、配对、数据目录和实例交接
- [更新日志](CHANGELOG.md) · [本地开发](guides/workspace.md#本地开发) · [MIT 许可证](LICENSE)

## 合作与交流

个人使用遇到问题，可以[提交 Issue](https://github.com/tianemon/EasyMint/issues) 或加入 QQ 群 **730870205**。

如有企业部署或定制需求，请联系开发者：[QQ 邮箱](mailto:811978297@qq.com) · [Gmail](mailto:th811978297@gmail.com)
