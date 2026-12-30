# MiBo 服务

EasyMint 资源目录中的 `mibo-deploy/mibo-deploy.tar.gz` 是通用部署包。Mint 通过 SSH 发送新安装所需的包；手工安装也可从 EasyMint 资源目录取出这个包，在解压前核对同目录 `mibo-release.json` 的 `sha256`。准备支持 `node:sqlite` 的 Node.js 和 npm；安装器使用目标账户的 npm 源或缓存，按锁文件安装适配本机的依赖。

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

插件包按主机安装，不随会话交接。可在原主机导出 .mibo.json，经核对后在目标主机导入。导出的包包含源码和构建产物，不含 plugins/data 下的用户资料、服务账号环境或外部 CLI。原始插件数据需单独保留。插件里的命令和 Node 代码以目标主机的 MiBo 服务账号运行，导入时请核对来源。使用反向代理时，插件通道沿用主机设置的可信 HTTPS 转发要求。

交接使用 `mintbot/mintbot_<对话UUID>.jsonl` 和同名目录中的任务账本、子 Agent 日志。已同步的笔记、手账和关联素材随 `mintbot/personal-pages.sqlite` 一起交接。交接前请在各端确认待同步的修改已提交。从仍用 `initial` 会话的开发构建切换时，请在新的数据目录初始化 MiBo。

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

从 MiBo 0.2.6 升到 0.2.7 时，在有管理权限的电脑上更新原实例。重连后核对主机版本、设备列表和已有对话。独立部署的主机要单独更新；仅升级客户端时，旧主机暂时无法使用插件、笔记和资料库等新功能。

- 原有配对继续使用。使用过电脑文件访问的用户，请在目标电脑的「主机与设备 → 本机权限」核对「操作电脑」。它同时授予命令执行能力。只需访问登记项目时可单独使用「操作项目」。
- 旧主机保存的联网关闭状态会保留。需要重新启用时，在管理电脑上请 Mint 打开该主机的联网搜索和抓取。主机和电脑各自保管联网密钥。
- 新主机默认开启笔记和资料库。要启用手账或记账，打开桌面 MiBo「更多 → 管理扩展」或手机「功能 → 插件管理 → 内置功能」。[插件与工具设置](../prompts/mibo-handbook/plugins.md)


新版桌面连接运行中的 MiBo 后，会比较主机版本和当前 EasyMint 随包的 MiBo 版本。任何带有更高版本部署包的已配对桌面都可以从 MiBo 设置把随包运行件发送给主机，不需要从原部署电脑操作，也不单独查找线上发行。主机核对包内容、准备依赖并检查新运行件；成功切换后仍沿用原服务账户、数据目录、TLS 和配对。准备失败不切换。随桌面启动的 MiBo 仍由桌面管理启停，不会在关机后继续工作。

支持手动服务恢复的启动器在主服务退出后保持守护入口在线。已配对且有主机管理权的手机或电脑可在「MiBo 主机」中手动重启已安装服务。对较早的独立启动器，需用同一用户、服务地址和数据根目录的原部署安装器替换启动器；只升级其工作进程或守护进程不会增加启动器操作。成功后可从原配对核对主机运行状态，再使用常规随包更新。

已有同机 HTTPS 反向代理时，保持 MiBo 后端只监听回环，并在原服务环境设置 `EASYMINT_MIBO_MOBILE_TRUST_TLS_PROXY=1`。代理按实际 HTTPS 连接覆盖 `X-Forwarded-Proto`，原样转发 `/host-recovery/status`、`/host-recovery/restart`、`/host-update/status` 的 POST 和 `/host-update/bundle` 的 PUT，保留配对请求头和 PUT 的 `Content-Type`、`Content-Length`，上传大小允许当前部署包（主机上限 96 MiB）。Nginx 可在现有 MiBo 代理位置设 `client_max_body_size 96m;`，要把客户端上传进度及时传给主机，可使用 HTTP/1.1 和 `proxy_request_buffering off;`。已正确配置这项信任和转发的代理无需另开端口或重新配对。直接由 MiBo 对外提供 HTTPS 时无需设置该变量。新版守护程序沿用原 HTTPS 地址、端口和证书，在同一入口提供更新状态 WebSocket；工作进程重启时，已配对桌面的状态连接继续可用。

**重启期间的更新状态：** 内置本机主机会给启动它的桌面提供独立的回环状态通道。独立主机可选择在现有同机可信 HTTPS 代理为 `/host-update/events` 增加一条 WebSocket Upgrade 转发，目标是守护进程在 `127.0.0.1` 上的状态端口。用原服务环境中的 `EASYMINT_MIBO_UPDATE_STATUS_PROXY=1` 和 `EASYMINT_MIBO_UPDATE_STATUS_PORT=<仅回环端口>` 启用；保留配对请求头，并覆盖 `X-Forwarded-Proto`。不开放新的公网端口，不改变现有业务路由。未配置这一条时桌面沿用原更新状态查询，工作进程重启后再确认结果。

守护进程与工作进程随同一个部署包交付，版本分别核对。守护进程的首版是 `0.1.0`，不沿用 MiBo 工作进程或 EasyMint 桌面的版本号。只更新工作进程时保留常驻守护和状态通道；更换守护只发生在它自己的版本较新时，由原有入口试启并核对同一实例，无法启动会报告实际失败并保留上一可用的程序，等待用户操作。守护自身切换时状态通道可以短暂重连。

安装器使用服务实际运行的 Node.js 来调用相同安装下的 npm，标准 Linux 用户服务不依赖交互 SSH 的 PATH。若采用独立或定制 npm，可在原服务环境设置 `EASYMINT_MIBO_NPM_CLI` 为实际 npm CLI 的绝对路径。准备依赖仍使用该账号的 npm 源或缓存。

### 旧主机的一次性升级

随 EasyMint `1.9.0` 至 `1.10.2` 安装的旧 MiBo 没有接收随包更新的接口。先让正在处理的任务收尾，用下列方式启动带更新能力的随包版本。完成这一次后，平时只需在同一个 MiBo 设置里更新。

- **桌面内置主机：** 先用正式安装器升级 EasyMint 并启动原实例，不新建主机或清理原数据。
- **标准 Linux 用户服务：** 若桌面能核对已有 SSH 部署记录和管理权限，设置里的同一按钮可原位升级一次。也可在原服务账户下解压新随包版本，执行 `EASYMINT_MIBO_UPDATE_ONLY=1 ./install.sh "$(cat version)"`。只替换运行件并重启原服务，不重写 systemd 单元、配置或环境文件。定制单元请采用原有更新方式，让原单元用同一 `--root` 启动新包的 `mibo serve`。
- **标准 Windows 计划任务：** 在原服务账户下解压新随包版本，用原来的监听地址和端口运行 `./install-windows.ps1 -BridgeExisting -Version (Get-Content ./version -Raw).Trim() -ListenAddress <原内网IPv4> -Port <原端口>`。此前自定义了 `DataRoot`、`InstallRoot` 或 `TaskName`，传入原值。已经具备分离守护但启动器仍不支持服务恢复的标准任务，原部署的 EasyMint 可自动核对配对实例并发起一次启动器升级；从原安装环境手动迁移时，额外传入原实例 UUID（`-ExpectedInstanceId`）和已核实的当前 MiBo 工作进程版本（`-ExpectedWorkerVersion`）。仅替换经过核对的任务启动动作，沿用账号、触发器、TLS 和数据；地址、目录或任务不匹配时不替换。自定义任务由原部署方式更新。
- **前台自管进程：** 在另一目录解压新随包版本并执行 `node install-runtime.cjs`。停止旧服务，用新目录的 `./mibo serve` 启动，保留原 `--root` 和监听、证书参数；Windows 可用 `node mibo-host.cjs serve`，并指定本版本的 `--resources` 路径。保持由同一低权限账户运行。

从原主机手动升级后，沿用原来已经配对的桌面。若已主动解除配对且旧部署回执无法续接，在原服务账户运行新版 `./mibo invite`，从「连接已有 MiBo」继续使用同一实例，不新装主机或重建数据目录。

### 容器

使用含 Node.js 和 npm 的镜像，以非 root 账户从解压的随包版本启动 `./mibo serve --root /var/lib/mibo`。把 `/var/lib/mibo` 挂载为该账户可写的持久卷；会话、身份、新运行件和更新选择都留在这个卷中。只读容器还要给 npm 一个可写缓存（例如设 `npm_config_cache=/var/lib/mibo/.npm-cache`）和可写的临时目录。跨容器或设备连接时，按原 HTTPS 配置挂载证书和私钥并指定监听地址；不挂载宿主 Docker Socket。桌面更新切换卷内运行件，不修改基础镜像；升级旧容器时，用新随包版本重建镜像并挂回原来的数据卷，不同时启动两个实例。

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
