# MiBo 桌宠 · 动作编排 v2

**状态由 MiBo 自己触发，自由互动才走 MCP。** 工作、核对、等待、完成、失败等来自 MiBo 的真实活动，由本地播放器响应；不调用模型来“猜”工作进度。动作不能写任务状态、伪造文件抛接、操作设备或触发另一个工具。

## 例子：先偷看，再边挥手边眨眼

在已配对的管理桌面打开桌宠和模型互动，通过桌面聊天说「先往上瞄一眼，再用左手挥两次，边挥边眨右眼」。模型可调用 `mibo_perform`：

```json
{
  "steps": [
    {"action":"glance","target":"up","intensity":0.45,"delayMs":60,"holdMs":200,"easing":"ease_in"},
    {"action":"wave","side":"left","intensity":0.7,"durationMs":980,"repeat":2,"easing":"smooth",
     "parallel":[{"action":"blink","side":"right"},{"action":"smile","intensity":0.5},{"action":"nod"}]}
  ],
  "bubble":"嘿！"
}
```

整段约 2.84 秒。第一步用默认 620 ms，加 60 ms 延迟和 200 ms 停留；第二步两遍各 980 ms。气泡可省略，长度 1–48；关闭桌面预览后只传动作给窗口。模型没有原始骨骼角度、脚本、路径、坐标或设备 ID 入口。

## 指令

- `mibo_pet_capabilities({})`：查看当前形象、人格、基础动作、预设展开、限额、挂载状态与片段 ID。不执行动作。
- `mibo_perform({steps,bubble?})`：每轮最多交给当前桌宠一次；主机将宏及挂载片段展开成基础步骤。回执表示窗口已接收，不表示播放完毕。
- 动作顺序执行。展开后 1–16 步，总时长含自动复位 ≤30 秒。时长 = `delayMs + repeat × (durationMs + holdMs)`。并行层不另外累计时长。

| 原语 | 语义 | 可调参数 |
| --- | --- | --- |
| wave / offer_hand | 挥手 / 伸手 | side：left（默认）、right、both，相对角色 |
| blink | 眨眼 | side：left、right、both（默认） |
| glance | 临时转头看 | 必须指定 target：left、right、up、down、front，按屏幕方向 |
| tilt / nod / shy / smile / bow | 歪头 / 点头 / 害羞 / 微笑 / 欠身 | 以上九种瞬时动作均可调整 intensity：0–1，默认 1 |
| look_away / look_back | 移开目光 / 回看 | 持续到下一次切换或自动复位 |
| chair_in / sit / stand / chair_out | 摆椅 / 坐下 / 起身 / 收椅 | 先摆椅再坐，起身后方能收椅；结尾自动补齐复位 |
| wait | 停一拍 | 维持当前姿态，默认 620 ms |

每个基础步骤可指定 `durationMs`（120–3000）、`delayMs`（执行前一次，0–2000）、`holdMs`（每遍停留，0–2000，普通瞬时动作停在中点，铁锤在蓄力点停留，撕纸在扯开前停留，跺脚生气在抱臂时停留，持续状态停在末尾）、`easing`（linear / smooth / ease_in / ease_out）。瞬时动作及 wait 可指定 `repeat`（1–4）。`parallel` 最多三层，只接受九个瞬时动作及各自 side/target/intensity，跟随主动作节拍。头部、躯干、同一侧手臂或眼睛、嘴部各占一个通道，冲突整段退回，不静默覆盖。可让左手挥手同时右手伸手。

预设步骤只传 action。桌面 v2 还支持 `thank_you`（致谢）、`ponder`（思考）、`cheer_on`（加油）和 `goodnight`（道晚安），旧协议与手机端保持原指令集。原有预设包括 `greet`（形象签名叠加人格倾向）、`peek`（偷看）、`high_five`（伸手击掌）、`take_seat`（完整搬椅）。例如 `{"steps":[{"action":"peek"},{"action":"greet"}]}`。角色切换、拖拽、文件接力、更新的触碰可使旧动作失效。点头、手、身体或椅子时，开启模型互动会单独调用一次只允许返回动作的模型；忙碌、离线或未开启时用本地编排。

## 挂载 MiBo 写的动作

将下面的 **数据** 保存到当前 MiBo **主机**数据目录 `mintbot/mibo-pet-clips.json`（与 profile.json 同级），下一轮 v2 桌面互动会重新读取；移走文件即取消后续挂载。已有文件时应合并 clips，避免覆盖原片段。也可让 MiBo 写独立程序生成这个 JSON，再由用户安装导出的数据；播放器不会加载代码、运行模型脚本或自动下载安装。

```json
{
  "version":1,
  "clips":[
    {"id":"quiet_hello","steps":[
      {"action":"glance","target":"left","durationMs":520},
      {"action":"wave","side":"right","intensity":0.5,"parallel":[{"action":"blink","side":"left"}]}
    ]}
  ]
}
```

确认 `clipStatus` 为 `ready` 且 `clipIds` 有该 ID 后，调用 `mibo_perform`，例如 `{"steps":[{"action":"clip","clipId":"quiet_hello"},{"action":"nod"}]}`。片段只能引用基础步骤，不接受气泡、文件路径、URL、脚本或递归。包 ≤64 KiB，1–32 个唯一 ID，首字符小写英文，其余小写英文、数字、下划线或连字符，总长 ≤40。损坏的包标记 invalid，不影响内置动作或普通聊天；包中每个片段和展开后的完整演出均经过验证。

## 作用范围

- 主机通过 MCP SDK 的内存传输与受本轮约束的客户端通信，不新增端口。发给签发票据的管理桌面，90 秒有效。设备、模型开关、窗口、角色及一次性票据在实际发送/接收时复核。
- 主机状态和桌面票据都明确支持 v2 才启用详细参数。旧桌面的可见基础动作仍为原 15 项，最多八步，不发复杂参数、挂载片段或 glance。
- 手机端本次不作为自由动作目标；语音直调和可执行插件安装也没有开放。原有文件接力只由真实文件事件触发。
