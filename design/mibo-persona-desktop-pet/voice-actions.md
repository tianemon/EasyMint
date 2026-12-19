# 通话中的角色动作

通话沿用当前供应商、麦克风状态和互动开关，不自动修改设置。先打开模型互动，桌面等角色加载完成，Android 保持 MiBo 聊天前台，再拨号。关闭互动或更换窗口/形象/主机后，旧通话不能接管重新打开的角色；重新拨号才重新绑定。

- **百炼 Qwen-Audio-Live**：在前台 `session.tools` 只注册 `mibo_perform`。从控制连接 `session.event` 取完整的 function_call，按通话内 call_id 去重，回传 `session.item.create` 的 function_call_output。只提交角色动作，不把函数参数、工作指令交给另一个模型。仅在有效接收后回 `accepted: true`，不是“播放完毕”。示例：“挥右手，同时微笑”。[客户端协议](https://help.aliyun.com/zh/model-studio/qwen-audio-live-client-events) / [服务端事件](https://help.aliyun.com/zh/model-studio/qwen-audio-live-server-events)
- **OpenAI GPT-Live 1.1**：沿用 client delegation。它不给前台函数及参数；无需切换成另付费的 Responses 后台。只在收到本通客户端委派、转写收齐且静默 1.2 秒后，本地识别完整的简短动作指令，如“先挥挥手，再点点头”。单独收到转写、否定、问句、夹杂工作内容均不触发本地动作；其他委派仍按原有工作路径交接。复杂编舞需使用百炼前台函数或文字端。[委派协议](https://developers.openai.com/api/docs/guides/live-delegation)
- **执行端**：桌面凭当前连接及管理权限、互动开关和已就绪的窗口，用现有进程内 MCP、角色预设和一次性票据；手动触碰、拖拽、抛件优先。Android 只用当前配对的前台女仆，通过本地动作校验器和播放器接收同名函数，支持 12 个基础动作；不在手机运行 MCP 服务。两端都不能从参数选择设备、修改任务、执行脚本或挂载文件。

离线回归：桌面运行 `vitest run app/main/services/mibo-live-desktop.test.ts app/main/services/mibo-desktop-companion.test.ts app/main/services/mibo-pet-mcp.test.ts`；Android 在移动仓库运行 `node --test tests/mibo-live-{pet,direct,rtc}.test.mjs`。测试使用模拟信令和角色接收器，真实通话的触发率、口音识别与设备帧率需另验。
