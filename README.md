[English](README.en.md)

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/appicon-dark.png" />
    <img src="assets/appicon-light.png" width="88" alt="EasyMint" />
  </picture>
</p>

<h1 align="center">EasyMint · MiBo</h1>

<p align="center"><strong>开源 AI 编程工作台，以及可以自部署的个人 Super Agent。</strong></p>

<p align="center">
  <a href="https://tianemon.github.io/EasyMint/#tour"><strong>在线体验</strong></a> ·
  <a href="https://github.com/tianemon/EasyMint/releases/latest">下载桌面端</a> ·
  <a href="https://github.com/tianemon/EasyMintMobile/releases/tag/v0.3.0">下载安卓端</a> ·
  <a href="#部署-mibo">部署 MiBo</a>
</p>

## 你可以拿它做什么

### 个人使用

- **做一个自己的项目。** 用 EasyMint 说清想法、试用可点击的原型，再让 Mint 实现。已有项目也能直接打开，继续开发、运行测试、查看每轮代码改动。
- **把手头的事交给 MiBo。** 比如让它到点继续检查一项任务，或到已授权的 Windows 电脑上核对某个项目。派单后可以继续聊天，进度和结果会回到对话，也能按主题回看。
- **用自己的云服务器和模型。** 不方便使用 Dots、Muse 等海外助手，或不想为助手另买月度订阅，可以在轻量云服务器上自部署 MiBo，接入 DeepSeek API 按量使用。服务器费用另计。

### 企业使用

- **在自有环境部署。** 把 MiBo 部署在内网或自有服务器上，接入团队使用的模型，按设备授权管理项目。
- **按业务定制。** 以 MiBo 为开源 Super Agent 底座，接入内部工具和流程。比如让它定期核对项目进度、把结果汇总到对话。定制需求见[合作与交流](#合作与交流)。

## 在线体验

[打开官网互动工作台](https://tianemon.github.io/EasyMint/#tour)，无需安装、登录或填 API Key。可以实际点一遍创建项目、MiBo 配对与后台派单，也能查看代码差异、试用消息队列。演示使用示例数据，不会访问本机文件或真实设备。

### 产品演示视频

https://github.com/user-attachments/assets/6f5104ec-d870-46e1-942b-42a9b10dbe99

1 分 41 秒 · MiBo 部署、后台任务和 EasyMint 工作台。[在官网观看](https://tianemon.github.io/EasyMint/#demo-video)

## MiBo 安卓版

扫码连接桌面或自部署的 MiBo 主机，在手机上聊天、收文件和处理待办

<p align="center">
  <a href="https://github.com/tianemon/EasyMintMobile/releases/tag/v0.3.0">
    <img src="docs/assets/readme/mibo-android.png" width="320" alt="MiBo 安卓聊天界面示意，使用演示内容与模拟手机外壳" />
  </a>
  <br />
  <sub>界面示意，使用演示内容</sub><br />
  <a href="https://github.com/tianemon/EasyMintMobile/releases/tag/v0.3.0"><strong>下载安卓端 · GitHub Releases</strong></a>
</p>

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

MiBo 使用独立的模型配置。EasyMint 和 MiBo 开源、不收应用订阅费，模型、云服务器或其他第三方服务各自计费。[服务端部署与运维说明](resources/mibo/README.md)

## 本地数据与权限

开发项目文件和会话默认保存在本机，MiBo 的会话保存在你指定的主机。调用模型时，相关内容会发给所选供应商。开发会话可选择只读、标准或完全访问；完全访问不使用系统沙盒。[隐私与数据处理](PRIVACY.md) · [权限和环境说明](guides/workspace.md#权限与执行环境)

## 文档

- [工作台使用指南](guides/workspace.md)：模型、搜索、语音、Skills / MCP、手机连接、权限和安装说明
- [MiBo 服务端指南](resources/mibo/README.md)：手动部署、配对、数据目录和实例交接
- [更新日志](CHANGELOG.md) · [本地开发](guides/workspace.md#本地开发) · [MIT 许可证](LICENSE)

## 合作与交流

个人使用遇到问题，可以[提交 Issue](https://github.com/tianemon/EasyMint/issues) 或加入 QQ 群 **730870205**。

MiBo 也可以作为企业自部署的开源 Super Agent 底座，接入内部工具和业务流程。如有定制需求，请联系开发者：[QQ 邮箱](mailto:811978297@qq.com) · [Gmail](mailto:th811978297@gmail.com)
