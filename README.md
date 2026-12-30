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
  <a href="resources/mibo/README.md"><img src="https://img.shields.io/badge/MiBo%20Host-0.2.7-8250DF?style=for-the-badge" alt="MiBo Host 0.2.7" /></a>
</p>

<p align="center">
  <a href="https://github.com/earendil-works/pi/releases/tag/v1.12.0"><img src="https://img.shields.io/badge/Pi%20SDK-1.12.0-AC5A27?style=flat" alt="Pi SDK 1.12.0" /></a>
  <a href="https://github.com/electron/electron/releases/tag/v43.8.10"><img src="https://img.shields.io/badge/Electron-43.8.10-214267?style=flat&amp;logo=electron&amp;logoColor=9FEAF9" alt="Electron 43.8.10" /></a>
  <a href="https://react.dev/"><img src="https://img.shields.io/badge/React-19.3.0-147E9A?style=flat&amp;logo=react&amp;logoColor=61DAFB" alt="React 19.3.0" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-64748B?style=flat&amp;logo=opensourceinitiative&amp;logoColor=white" alt="MIT license" /></a>
</p>

<p align="center"><strong>EasyMint 是开源 AI 编程工作台。内置的 MiBo 是可自部署的企业级 Personal Agent 通用底座。</strong></p>

<p align="center"><a href="https://tianemon.github.io/EasyMint/#tour">在线体验</a> · <a href="https://github.com/tianemon/EasyMint/releases/latest">下载桌面端</a> · <a href="https://github.com/tianemon/EasyMintMobile/releases/latest">下载 Android</a> · <a href="#部署-mibo">部署 MiBo</a></p>

[![你可以用 EasyMint 做什么？ 观看演示 · 1 分 28 秒](docs/assets/readme/walkthrough.jpg)](https://tianemon.github.io/EasyMint/#demo-video)

**[观看演示 · 1 分 28 秒](https://tianemon.github.io/EasyMint/#demo-video)**　「古法」的首版在手机上显示不全。看 Mint 如何生成安装包，再看 MiBo 如何接收截图、交办修改，把修订版送回手机。

[在线体验工作台](https://tianemon.github.io/EasyMint/#tour) · 使用示例数据，无需安装、登录或填写 API Key。

## 功能速览

| 场景 | 可以做什么 |
| --- | --- |
| 项目开发 | 让 Mint 先做原型，在内置浏览器里试用，再逐个文件检查改动，保留或撤销 |
| 任务协作 | 排队发送消息、引导运行中的任务、钉住报告、逐项确认验收清单 |
| 跨设备工作 | 让 MiBo 向已授权的电脑派单、取回原文件，在手机上接收进度和成果 |
| 项目协作 | 把多个工作目录加入同一项目，搜索历史对话，把可填写和提交的卡片固定到项目页面 |
| MiBo 个人工具 | 电脑打开「更多」，手机打开「功能」。默认提供[笔记](resources/prompts/mibo-handbook/notes.md)和[资料库](resources/prompts/mibo-handbook/library.md)，可按需启用[手账](resources/prompts/mibo-handbook/journal.md)和[记账](resources/prompts/mibo-handbook/ledger.md) |
| 自制插件 | 请 MiBo 把常用操作做成工具或页面，从聊天、文件或功能入口使用，在[插件管理](resources/prompts/mibo-handbook/plugins.md)里开关或恢复版本 |
| 消息接入 | [微信、QQ、飞书等](resources/prompts/mibo-handbook/channels.md)私聊接续，[群聊](resources/prompts/mibo-handbook/groups.md)独立设置上下文和职责 |
| 语音与角色 | [全双工语音](PRIVACY.md#28-mibo-语音通话可选)、通话中打断、桌面角色与[自定义动作](docs/mibo-pet-packs.md) |
| 图像生成 | 在「设置 → 模型」开启图像生成，选择生图供应商。可以直接描述画面、附上参考图或继续修改上一张，结果保存在项目中 |
| 模型与扩展 | 多供应商、联网搜索、Skills、MCP、记忆与项目权限 |

## 快速开始

1. 从 [GitHub Releases](https://github.com/tianemon/EasyMint/releases/latest) 下载桌面端。
2. 在首次引导里连接模型供应商，按供应商要求使用账号授权或 API Key。
3. 选择直接新建、详细指引或打开已有目录。直接新建只需填写名称和保存位置，之后可在项目菜单添加其他工作目录。

| 平台 | 安装包 |
| --- | --- |
| macOS · Apple 芯片 | `.dmg` |
| Windows · x64 | `.exe` 安装版 / `.zip` 免安装版 |
| Linux · x64 | `.AppImage` / `.deb` / `.tar.gz` |

<details>
<summary>macOS 首次打开被拦截怎么办？</summary>

当前安装包未使用 Apple Developer ID 签名，也未通过公证。确认从官方发行页下载后，可在「系统设置 → 隐私与安全性」选择「仍要打开」。详见[安装与更新](guides/workspace.md#安装与更新)。

</details>

Windows ZIP 免安装版和 Linux 需要手动更新；更多细节见[安装与更新](guides/workspace.md#安装与更新)。[Gitee](https://gitee.com/tianemon/easymint) 是代码镜像，安装包从 GitHub 发布。

<a name="agent-模板"></a>
## 部署 MiBo

- **在本机试用：** 打开 EasyMint 侧边栏的 MiBo，选择「让 Mint 帮我配置 MiBo」，按提示在本机启动。
- **长期使用：** 推荐部署到自己的轻量云服务器；也可用局域网主机。在配置流程中选择已有的 SSH 连接，按提示部署并连接。已部署的 MiBo 可用配对信息连接其他 EasyMint 客户端；管理设备上的项目需要该设备授权。

桌面安装包内含 MiBo 部署包。更新桌面不会自动更新已部署的独立主机；需要使用新版主机功能时，请同时更新主机。MiBo 使用独立的模型配置。EasyMint 和 MiBo 开源、不收应用订阅费，模型、云服务器或其他第三方服务各自计费。[服务端部署与运维说明](resources/mibo/README.md)

### 手机上使用

- **接续项目**：在同一局域网内配对桌面 EasyMint，继续电脑上的项目会话。
- **连接 MiBo**：在 [Android 客户端](https://github.com/tianemon/EasyMintMobile) 单独配对兼容的 MiBo 主机，收发文件、处理待办。视频中的设备已配对并授权。

### 企业部署与定制

MiBo 是企业级 Personal Agent 通用底座，可部署到内网，按业务接入团队的模型、工具和工作流。[联系开发者](#合作与交流)了解定制方案。多主机集群、企业级权限和部署编排尚未提供。

## 本地数据与权限

开发项目文件和会话默认保存在本机，MiBo 的会话保存在你指定的主机。调用模型时，相关内容会发给所选供应商。开发会话可选择只读、标准或完全访问；完全访问不使用系统沙盒。[隐私与数据处理](PRIVACY.md) · [权限和环境说明](guides/workspace.md#权限与执行环境)

## 文档

- [工作台使用指南](guides/workspace.md)：模型、搜索、语音、Skills / MCP、手机连接、权限和安装说明
- [MiBo 服务端指南](resources/mibo/README.md)：手动部署、配对、数据目录和实例交接
- [更新日志](CHANGELOG.md) · [本地开发](guides/workspace.md#本地开发) · [MIT 许可证](LICENSE)

## 合作与交流

个人使用遇到问题，可以[提交 Issue](https://github.com/tianemon/EasyMint/issues) 或加入 QQ 群 **730870205**。

如有企业部署或定制需求，请联系开发者：[QQ 邮箱](mailto:811978297@qq.com) · [Gmail](mailto:th811978297@gmail.com)
