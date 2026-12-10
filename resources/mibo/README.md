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

先让原 MiBo 的任务收尾，再退出原服务。在原机器运行 `./mibo transfer-out --root <原数据目录> --output <交接目录>`。导出后原实例进入已交接状态，保留其数据供核对。将完整交接目录复制到目标机器，在目标服务启动前运行 `./mibo transfer-in --root <新的数据目录> --source <交接目录>`，然后用该数据目录启动。聊天、人格、记忆、任务记录和 MiBo 的计划一并接续。计划按暂停状态接续，设备和模型由用户在新实例设置。

交接使用 `mintbot/mintbot_<对话UUID>.jsonl` 和同名目录中的任务账本、子 Agent 日志。从仍用 `initial` 会话的开发构建切换时，请在新的数据目录初始化 MiBo。

### Android 后台消息通知

在手机端开启 MiBo 通知并允许系统通知，建议在最近任务中锁定 EasyMint。手机通过已配对的连接接收新回复提示，不传消息正文。反向代理需要将 `/notifications` 的 WebSocket Upgrade 转发到 MiBo 服务，不需要额外开放端口。离线或被系统终止期间不会补发通知，重新打开后在聊天中查看消息。

### 客户端全双工通话

在桌面或 Android 的「语音 → 全双工通话」配置该设备的 OpenAI 或阿里百炼 Key；阿里需填写北京业务空间 ID。语音 Key 不随配对传输、不由 MiBo 主机保存。原来用于手机云端语音的环境变量不再生效，需更新 Android 客户端。主机仍单独配置 MiBo 处理文字任务用的模型。

通话时，客户端与语音供应商直接收发音频；MiBo 主机通过已配对的连接接收文字任务、转写和通话记录，不转发音频。项目、文件等操作仍遵循原有设备和任务权限。连接远程主机需要 HTTPS；在同机反向代理终止 TLS 时，可让 MiBo 仅监听回环并设置 `EASYMINT_MIBO_MOBILE_TRUST_TLS_PROXY=1`。可信代理须覆盖客户端传来的 `X-Forwarded-Proto`，并转发 `/chat`。

## 已部署主机的更新

已安装桌面端连接 MiBo 后会检查当前主机版本，不扫描网络，也不自动部署主机。有较新版本时，EasyMint 侧栏会出现「MiBo 有更新」，点开 MiBo 设置即可看到当前版本、可更新版本和更新方式。未连接的主机等恢复连接再检查。

- 随 EasyMint 启动的本机服务随桌面应用更新。
- 已用此设备通过 SSH 部署的标准 Linux 用户服务（云端或局域网），当前设备仍有主机管理权时，可以一键更新。确认后服务短暂重启，不重新配对，不替换对话、模型 Key 或部署模式。
- 仅配对的设备、其他部署环境和独立 Windows 服务仍需回到原部署环境更新。旧主机不报告版本时，只在可信的原 Linux SSH 部署路径上核对运行中的实例；不会把旧部署记录当作当前版本。
- 版本候选来自随当前 EasyMint 安装的 MiBo 发布包，非在线更新源。正式客户端只提示更高的稳定版本；同版本的两个构建哈希不用于判断先后。
