# MiBo 服务

EasyMint 资源目录中的 `mibo-deploy/mibo-deploy.tar.gz` 是通用部署包。Mint 通过 SSH 发送这个包。也可以直接在目标机解压。准备兼容的 Node.js 和 npm，安装器会使用目标账号的 npm 源或缓存，按锁文件安装适配本机的依赖。

运行 `./install.sh` 安装依赖并注册 Linux 用户级 systemd 服务。按服务器配置启用用户 lingering 后，服务可在退出 SSH 后继续运行。用 `systemctl --user status easymint-mibo` 查看状态。需要前台运行时，在解压目录执行 `node install-runtime.cjs`，再执行 `./mibo serve`。数据目录默认为 `~/.mibo-host`。

服务默认监听 `127.0.0.1:47779`。已有私网 HTTPS 入口可代理到回环地址。直接提供 HTTPS 时，使用 `--host`、`--cert` 和 `--key` 配置监听地址与证书。systemd 可在 `~/.config/easymint-mibo/service.env` 设置 `EASYMINT_MIBO_BIND`、`EASYMINT_MIBO_PORT`、`EASYMINT_MIBO_TLS_CERT` 和 `EASYMINT_MIBO_TLS_KEY`。
可用 `--deployment-mode cloud|lan|local` 或 `EASYMINT_MIBO_DEPLOYMENT_MODE` 标明部署形态。独立服务未配置时保持未知（监听地址不能区分云和局域网）；内置本机实例自动标识为 `local`。此字段和主机名仅用于说明，不授予设备或项目权限。SSH 安装可传 `server.deploymentMode`，Linux 手工安装可运行 `./install.sh "$(cat version)" cloud`（按需替换形态）。指定值写入独立的 `deployment.env`；若检测到已在 systemd 或 `service.env` 手工配置，请省略安装参数以保留原设置，或直接修改原配置。

首次配对可在服务器运行 `./mibo invite`，在桌面的「连接已有 MiBo」使用服务地址、邀请及自签证书指纹构成的配对信息。也可以让 Mint 在 SSH 安装时完成配对。之后在管理设备的「MiBo 设置 → 设备」添加或解除配对。

服务器 API Key 在数据目录的 `agent/auth.json` 对应供应商中配置。自定义供应商和模型写在 `agent/models.json`。请 Mint 选用或核对实际模型。

自动部署从正在运行的 EasyMint 读取通用包，通过 SSH 传输，并在目标机校验 SHA-256。服务端会核对包版本，内容相同的包可复用已安装的运行目录。会话和配置保存于独立的数据目录。

## Windows 主机

在桌面 Mint 中使用 `mibo_setup` 的 `ssh` 动作，把现有的 SSH 别名作为 `server.host`，并设置 `server.platform` 为 `windows`。运行件由当前 EM 传送，Windows 通过已安装的 Node.js 和 npm 安装锁定的依赖。服务安装至用户的本地应用数据目录，数据使用 `%USERPROFILE%\.mibo-host`，登录时由当前用户的计划任务启动。

工具使用 SSH 所连接的内网 IPv4 启动 HTTPS，默认端口为 47779。全新的 Windows 计划任务默认标识为 `lan`，也可显式指定部署形态。已有计划任务在省略形态时保留原样；安装器不覆盖不匹配的任务。`connectAfterInstall` 决定装好后是否将当前 EM 配对到该主机。用 `verify` 查询 `setupId` 的状态，日后配对时用 `connect` 携带同一个 `setupId`。服务就绪后，在 MiBo 的「设置 → 模型」核对或配置主机自己的供应商。

## 通过 SSH 配置桌面设备

用运行 EM 的系统账户登录目标设备，在该设备上运行随 EM 提供的 `mibo-host.cjs client-pair --root <EM 数据目录>`。从标准输入传入包含 `url`、`invite` 和 `fingerprint` 的 JSON。Windows 可用该版本的 Electron 以 Node 模式运行，使用 `ELECTRON_RUN_AS_NODE=1` 环境变量。配对成功后，EM 启动时会读取保存的设备连接。

目标 EM 的「设备」设置可开启或关闭「管理本机项目」。用命令行配置时，执行 `mibo-host.cjs client-grant --root <EM 数据目录>`，从标准输入传入 `instanceId` 与 `enabled`。配对回执提供 `instanceId`。

升级旧主机时，可在已配对设备的设置页复制认领信息。在实际运行 MiBo 的系统账户下执行 `./mibo claim-owner`，从标准输入传入 `instanceId` 和 `deviceId`。刷新设备列表后即可管理连接，已有配对无需重建。

## 接续 MiBo 实例

先让原 MiBo 的任务收尾，再退出原服务。在原机器运行 `./mibo transfer-out --root <原数据目录> --output <交接目录>`。导出后原实例进入已交接状态，保留其数据供核对。将完整交接目录复制到目标机器，在目标服务启动前运行 `./mibo transfer-in --root <新的数据目录> --source <交接目录>`，然后用该数据目录启动。当前会话、人格、基础记忆、任务记录和 MiBo 的计划可接续。计划按暂停状态接续，设备配对、模型和渠道凭据需在新实例设置。交接包当前不包含已分卷的历史归档；若需要完整旧记录，请保留原数据，不要把这个命令当成全量迁移或一键回退。

交接使用 `mintbot/mintbot_<对话UUID>.jsonl` 和同名目录中的任务账本、子 Agent 日志。从仍用 `initial` 会话的开发构建切换时，请在新的数据目录初始化 MiBo。

### Android 连接 MiBo

1. 用 [EasyMint Mobile Android 版](https://github.com/tianemon/EasyMintMobile/releases/latest) 和电脑上的 EasyMint 完成局域网配对。确保桌面 EasyMint 此时已连到要给手机使用的 MiBo 主机。
2. 在桌面 MiBo「设置 → 设备」点「手机扫码连接」，用 App 扫码，并在电脑上点「允许」。
3. 配对完成后，Android 会直接连接 MiBo 主机。云端主机地址必须能从手机访问且使用 HTTPS；若从外网访问，先用手机网络确认该地址可达。无需让手机访问桌面的开发会话端口，也不必让电脑继续开机。需要实际操作电脑文件时，电脑仍须在线并给予对应授权。

手机配对二维码不是桌面端连接主机用的 CLI 邀请。不要公开邀请信息、配对码或私钥。

### Android 后台消息通知

在手机端「通知与后台」开启「后台接收消息」并允许系统通知，建议在最近任务中锁定 EasyMint。手机通过已配对的连接接收新回复提示，不传消息正文。反向代理需要将 `/notifications` 的 WebSocket Upgrade 转发到 MiBo 服务，不需要额外开放端口。离线或被系统终止期间不会补发通知，重新打开后在聊天中查看消息。

### 客户端全双工通话

在 MiBo 的语音设置中配置当前设备使用的 OpenAI 或阿里百炼 Key（Android 入口为「通话设置」）；使用阿里百炼时填写北京工作空间 ID。语音 Key 不随配对传输、不由 MiBo 主机保存。主机单独配置处理文字任务的模型。

通话时，客户端与语音供应商直接收发音频；MiBo 主机通过已配对的连接接收文字任务、转写和通话记录，不转发音频。项目、文件等操作仍遵循原有设备和任务权限。连接远程主机需要 HTTPS；在同机反向代理终止 TLS 时，可让 MiBo 仅监听回环并设置 `EASYMINT_MIBO_MOBILE_TRUST_TLS_PROXY=1`。可信代理须覆盖客户端传来的 `X-Forwarded-Proto`，并转发 `/chat`。

## 已部署主机的更新

已安装桌面端连接 MiBo 后会检查当前主机版本，不扫描网络，也不自动部署主机。有较新版本时，EasyMint 侧栏会出现「MiBo 有更新」，点开 MiBo 设置即可看到当前版本、可更新版本和更新方式。未连接的主机等恢复连接再检查。

- MiBo 从 `0.2.1` 起独立编号。旧版 EasyMint `1.8.0`、`1.9.0`、`1.9.1`、`1.10.0`、`1.10.1` 随包主机可迁移到新系列。随 EasyMint 启动的本机服务仍随桌面应用更新；仅桌面版本变化不会触发独立主机升级。
- 已用此设备通过 SSH 部署的标准 Linux 用户服务（云端或局域网），当前设备仍有主机管理权时，可以一键更新。确认后服务短暂重启，不重新配对，不替换对话、模型 Key 或部署模式。
- 仅配对的设备、其他部署环境和独立 Windows 服务仍需回到原部署环境更新。旧主机不报告版本时，只在可信的原 Linux SSH 部署路径上核对运行中的实例；不会把旧部署记录当作当前版本。
- 版本候选来自随当前 EasyMint 安装的 MiBo 发布包，非在线更新源。正式客户端只提示更高的稳定版本；同版本的两个构建哈希不用于判断先后。

## 外部 Bot 连接

外部消息由常驻的 **MiBo 主机**接收。Mint 仍处理已经授权的项目与编程会话；来自外部渠道的消息不应直接进入任一现有 Mint 会话，Bot 的用户身份也不是桌面或手机的设备身份。桌面与 Android 的「连接」页管理的是配对的 MiBo 实例，两端不各自启动机器人。

用于常驻的部署方式与现有服务一致：Linux 可运行用户级 `easymint-mibo` 服务，或在容器、内网小主机等环境以前台 `./mibo serve` 运行。服务需要可写且持久化的主机数据目录、可用的模型及到所选平台和模型的出站网络。飞书、钉钉、企业微信、QQ 使用平台的出站长连接路径，个人微信使用 iLink 出站长轮询；仅收 Bot 消息不要求开放公网域名、监听端口或 Webhook。桌面与 Android 远程**管理**主机仍经现有 HTTPS 配对链路，和 Bot 接入是两条独立连接。只需本机管理的独立服务可继续监听回环地址。

先在有主机管理权限的设备打开「连接」。普通扫码配对不授予管理权；手机没有该权限时，从管理设备操作，不把平台用户当作配对设备。为每个平台准备专用 Bot，按页面提示配置凭据（个人微信用扫码），保存并启用连接后，在新版设置里确认一次本人账号；平台已通过微信扫码回传本人身份时，不需要再确认。没有账号候选时，用本人账号私发一条消息，回设置确认接入。首次识别可能不回复；群消息不能用来绑定本人。两个客户端配置的是同一台主机，凭据只需设置一次。一个 Bot 凭据只交给一个活跃的 MiBo 实例，避免争抢连接或重复处理；迁移时先停旧实例，再在新实例重新授权。

| 平台 | 平台端选项 | 在 MiBo 填什么 |
| --- | --- | --- |
| 飞书／Lark | 自建应用启用机器人并通过长连接订阅接收消息事件 | App ID、App Secret；国内版与国际版分别选对应入口 |
| 钉钉 | 应用机器人使用 Stream 模式 | Client ID、Client Secret |
| 企业微信 | 智能机器人选择 API 模式下的长连接 | Bot ID、Secret |
| QQ | QQ 开放平台的官方机器人 | App ID、App Secret |
| 个人微信 | iLink 本人扫码授权，若微信要求则输入扫码设备显示的验证码 | 由主机保存扫码结果；也可填写已有 Bot Token，不填个人账号密码 |

**本人私聊**：核对发送者 ID 后，在管理设备上显式设为本人账号。每个平台只指定一个本人账号，已有允许名单不会自动升级。之后发来的私聊排入同一条 MiBo 主会话，忙时等待，默认立即唤醒；关闭即时唤醒后每分钟检查。主聊天窗口不展示外部来往，但模型能接续理解已经读过和回复过的内容。不要绑定他人的账号。其他允许发信人以及群聊仍走隔离文字回复，不接触主上下文。未授权消息仅用于发现发信人，放行后需再发一条。

主机把允许的文本按平台存入私有目录内的 SQLite。模型按需查本人记录，不在每次请求里重载聊天记录。外部回合只能查当前本人私聊、回复原消息或不回复，不能选择收件人、管理主机、下载附件或操作设备。送达不确定时不重发；重启后待处理消息按原平台恢复，原连接限定的回复（例如企业微信）或过期的凭证可能无法继续送达。配置和待回复的敏感凭证用主机服务账户密钥加密；聊天正文是本机数据，备份时注意保护。

可直接在「连接」清除某个平台在该主机上的记录，也可以让 MiBo 给出入口，在管理设备确认。清除会丢弃该平台待处理消息，不会撤回已发消息，不影响平台客户端记录、其他平台或已经写入主会话的内容。更换机器人后需要重新绑定。

最小验收：同一 MiBo 实例的连接状态能从两个客户端查看；未授权发送者得不到模型回复；授权的纯文本消息在原渠道回复；关闭单个渠道不影响其他渠道；退出桌面后，独立运行的主机仍能处理消息。先在隔离实例和测试 Bot 上验收，不替换日用主机。本分支的代码验收不启动真实 Bot、不进行设备或云端联调。

协议参考：[飞书](https://github.com/larksuite/node-sdk)、[钉钉](https://github.com/open-dingtalk/dingtalk-stream-sdk-nodejs)、[企业微信](https://github.com/WecomTeam/aibot-node-sdk)、[QQ](https://github.com/tencent-connect/openclaw-qqbot)、[个人微信](https://github.com/Tencent/openclaw-weixin)。参与渠道横向对比的项目：[DeerFlow](https://github.com/bytedance/deer-flow/blob/main/docs/guide/im-channels.md)、[Hermes](https://hermesagent.com/docs/user-guide/messaging)、[cc-connect](https://github.com/chenhg5/cc-connect)。GitHub、邮件是事件或信息来源，不纳入这次 Bot 对话入口。
