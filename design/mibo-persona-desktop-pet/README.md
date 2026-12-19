# MiBo 桌宠 · 开发预览

[设计与可行性](可行性与详细设计.md) · [十二格动作校样](桌宠离线校样.webp) · [模型资产与校验](资产及校验.md)

## 先试一件事：点一下她的身体

在本分支的 EasyMint 仓库根目录执行（已备好依赖的工作树无需重复安装；新检出按项目要求先安装 Node 和 npm 依赖）。面向 macOS 与 Windows。

```sh
npm run demo:pet
```

这是离线的独立 Electron 桌宠，不启动 EasyMint 工作区、聊天或管理主机。它使用一次性临时目录，不读取生产账号和聊天历史，不需要配置模型。首次构建依赖安装与桌宠运行是两回事。看到桌宠后：

1. **点身体**。第一次应出现椅子，她坐下、看看别处，起身收椅。动作结束自动站好。
2. **点头，再点手**。重复触碰有两组轮换的表演。点身体能切断上一段。可直接拖动角色；透明区域应能操作后面的应用。
3. **右键 → 隐藏桌面角色**，退出本次预览。演示里「打开 MiBo」只显示离线说明，不进入账号。
4. 再运行 `npm run demo:pet -- --avatar=overtime`，比较不同形象对同一触碰的反馈。可选 `maid / energy / overtime / builder / teacher / catgirl`，可附加 `--en`。窗口只出现 2D 角色时，查看控制台的 3D 加载或 WebGL 错误。

快速预览只演示一款真实女仆模型和本地预设；有不同动作并不能证明模型已接管。若只想编译检查，用 `npm run build:pet-demo`，不启动窗口。

## 联调主应用

新建独立的测试数据目录，不复用正式资料。macOS 例如：

```sh
EASYMINT_HOME="$(mktemp -d)" npm run dev
```

避免同一台机器同时运行多个占用开发端口 5173 的工作树。仅在有意使用测试主机和模型额度时，才在该环境内配置模型。进入 **MiBo 设置 → 常规 → 桌面常驻 → 3D 桌宠 · 体验版**。独立预设影响桌宠表演，不覆盖原先的角色文件；自由模式复用已有设定。桌面端与主机需要同一版能力、管理权限及在线设备通道。

- 默认不请求模型。打开「让 MiBo 即兴互动」后，点击会请求主机的模型，发送部位、性格、上次动作名（若有）、语言、昵称及截取的人格说明，不附加工作聊天记录。点触只提供一个表演工具，不会创建普通聊天轮或工作任务。降级时标记「本地」。
- 正常桌面文字聊天可说「先装没看见，停一停，再偷偷瞄我一眼」。查看当轮工具是否调用了 `mibo_perform`。这条链路使用用户本次主动发出的聊天，不触发额外的触碰推理。动作回执表示发给了对应窗口，不代表播放已经结束。
- 「在桌面显示消息正文」关闭后，模型生成的气泡隐藏，预置本地短语仍可见。关闭 3D 可返回原桌面形象，同时关闭即兴互动。

## 复核

```sh
npm run typecheck
npm run check:i18n
npm run check:deps
npm run build:main
npm run build:pet-demo
npx --no-install vitest run app/main/services/mibo-pet.test.ts app/main/services/mibo-desktop-companion.test.ts app/main/services/mibo-desktop.test.ts app/main/services/mintbot-service.test.ts app/renderer/src/mibo-companion.test.ts app/renderer/src/pet app/renderer/src/components/settings/MintBotLayoutControls.test.tsx app/renderer/src/components/settings/MintBotProfileFeedback.test.tsx app/main/services/mibo-actor-feed.test.ts app/main/services/mibo-companion-results.test.ts app/main/services/mibo-companion-bubble.test.ts --maxWorkers=2
```

离线覆盖真实 GLB 关节和坐姿采样、本地预设、React 控件、模拟 WebGL 点透与销毁、Pi 假模型、临时回环连接及调用权限。未启动用户桌面窗口，未调用真实模型供应商，未生成安装包。实际透明合成、鼠标穿透与拖动、缩放及多显示器、GPU 负载和真实编舞品质仍需现场验收。
