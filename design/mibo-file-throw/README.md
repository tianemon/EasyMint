# 桌宠文件接力 · 第一版计划

范围：现有 MiBo 聊天里的真实交付文件卡。用户点击卡上的「抛给手机」，文件的匿名视觉副本离开聊天窗口，飞进同一显示器上桌宠的手里；桌宠蓄力，抛往屏幕边缘；安卓聊天中原有文件卡接住。不在聊天里再画一只 MiBo。

## 先确认「传」的是什么

已有的 send_file / 工作簿交付在主机落盘，消息 files[].id 指向该份文件。同一 MiBo 主机、同一代聊天中的配对手机仍通过其凭证、原有 /files/:id 读取。此功能不会把已经发到聊天的文件再上传一次，不创建重复消息，不把动画当作手机落盘或已读回执。点击只触发挥手接力，不给模型新增能传文件的工具，也不允许任意本地路径。

1. 桌面从当前在线会话的卡片取文件 ID、实例、代次和可见起点。限制为可信、前台工作区。文件名、路径、内容不进飞行窗口。用户关闭桌宠、系统减少动态效果、两窗分居不同显示器或显卡不可用时，真实卡片及现有下载保持可用。
2. 本地走透明、全穿透、短生命周期的浮层，用匿名文件图标替身。3D 女仆额外以本地演出曲线作「伸手、接住、抛出」，用真实手关节投影做锚点。屏幕坐标统一为 Electron DIP。中断、窗口关闭、显示器变化、连续点击均有取消和清理逻辑。
3. 主机只处理主动点击带来的短时事件。由登录的管理桌面发起；对自己和接收设备分别检查同一 generation 的真实文件读取权。在 /events 的在线认证连接上只给唯一已订阅且进入当前会话的手机发送临时提示。不广播、不排入可重放的 events 表、不碰持久游标。没有合适设备、多台设备、过期、旧版本时直接使用原卡。
4. 安卓在原有实时连接订阅，进入可见聊天且允许动态效果时发送 `{"channel":"mintbot:pet-throw-subscribe","value":{"active":true,"generation":"…","subscriptionId":"前台随机 UUID"}}`；退出或关闭时 active:false（无 generation）。临时事件 `{"channel":"mintbot:pet-throw","value":{"id":"UUID","fileId":"UUID","generation":"initial 或 UUID","instanceId":"UUID","subscriptionId":"前台随机 UUID"}}`。只在当前真实卡片存在时接球，按事件 ID 去重；不依赖两端时钟一致。新版主机不对老客户端发新帧。
5. 另做离线演示，标出示例文件，无主机、无账号、无发送。只做代码、离线测试和构建。真实桌面系统合成、跨屏缩放、手机接力待人工验收。

## 验收入口

**只看桌面，不碰账号：** 在这份工作树的 EasyMint 目录运行 `npm run demo:throw`。沿用桌宠离线演示的临时用户目录，不启动工作区、主机、文件存储或模型。第一次会看到带「离线演示 · 示例文件」标签的示例卡；停约一秒，纸张飞到 3D 女仆手里，再从屏幕上沿飞出。点身体重播。演示不会触发手机。启动需要本地 Electron、可用的 WebGL 和系统允许运动效果。

**真实文件卡：**

1. 运行含此改动的 EasyMint 与 MiBo 主机；安卓配套改动见同一开发目录下 EasyMintMobile 的 `acbe079`。只有客户端改动、主机仍跑旧版本时，不会有接力提示。这里没有自动部署、安装或替换正在使用的实例。
2. 管理桌面与配对手机连接同一主机、同一代 MiBo 聊天。桌面「设置 → MiBo → 常规」开启「桌面常驻」再开启「3D 桌宠 · 体验版」。无需开启模型演出。让桌宠和聊天卡片处于同一块屏幕。
3. 找到一张 MiBo 已经回传的真实文件卡（例如生成的 XLSX）。不要用尚未发送的附件、普通图片或文本内的文件名。仅一台 Android 打开同一 MiBo 聊天并保持该卡片完整可见。Android 在聊天可见、有焦点且未开启系统减弱动态时自动订阅，无独立开关。关掉预览和设置，避免滚动。
4. 在桌面卡上点「抛给手机」。纸张从图标位置出发，第 720 毫秒到掌心，第 1220 毫秒离手，第 1680 毫秒飞出屏幕。手机上 2D 形象接球，纸张落到原卡；点原卡才下载。桌面如显示「接力提示已发出」，只说明主机已向连接写入提示，不表示画面一定播放或文件已经保存。
5. 手机退到后台、离开聊天、文件卡滑出画面、两台手机同时订阅、撤销配对、窗口跨屏或中途拖走桌宠时，检查是否按条件静默跳过或停止动画。原卡不变，重连不补播。桌面视觉和主机提示互不依赖，单侧跳过时另一侧仍可完成。

## 代码与验证边界

- `MiBoDeliveryCard` 只从显式按钮发起。预加载和主进程校验窗口、前台焦点、结构、坐标和缩放。临时浮层独立隔离，只收图形和时间，不读卡片；按系统实际窗口原点校准 macOS 菜单栏偏移。手掌来自 GLB 的 HandL 局部点在 11 个姿态的投影，按 50 毫秒间隔插值。
- 主机收到请求即锁定唯一订阅连接，约 1.8 秒后检查原订阅、设备权限、已发布消息与文件对应关系。过期、重连、订阅切换、拥塞或权限失效不投递。不新增权限或文件上传协议。两端不共享时钟，跨设备衔接由相对延时近似，实际快慢受本地窗口冷启动和网络影响。
- 离线覆盖：真实 GLB 关节与纸张轨迹、模拟 Electron 窗口同步与取消、可信桌面入口、消息卡点击、真实回环配对与文件读取、双重权限、去重和订阅失效。测试使用隔离数据及本地回环，不调用模型。验证命令：`npm run typecheck`、`npm run check:i18n`、`npm run build:main`、`npm run build:pet-demo`，以及：

```sh
npx --no-install vitest run app/main/services/mibo-file-throw.test.ts app/main/services/mibo-file-channel.test.ts app/main/services/mibo-pet.test.ts app/main/services/mibo-desktop-companion.test.ts app/main/services/mibo-desktop.test.ts app/main/services/mibo-notifications.test.ts app/main/services/mibo-lan.test.ts app/main/services/mintbot-service.test.ts app/main/services/mintbot-timeline.test.ts app/renderer/src/mibo-companion.test.ts app/renderer/src/pet app/renderer/src/components/MiBoDeliveryCard.test.tsx app/renderer/src/components/settings/MintBotLayoutControls.test.tsx --maxWorkers=2
```

- 待实机确认：macOS/Windows 透明窗口与鼠标穿透、显示器缩放和层级、真实帧率、手机前后台切换以及端到端观感。未运行生产应用或安装手机端。
