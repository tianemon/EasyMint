# MiBo 主机慢消息：如何读一条时间线

在需要诊断的 **DEV 主机进程**启动时设置 `MIBO_TRACE_LATENCY=1`，从该进程现有的标准输出筛选 `[mibo-latency]`。不开启则不注册网络诊断、不输出时间点。不会补录过去的请求。无需开启代理的新工具、发测试请求或记录对话内容。

同一 `turn` 是同一 requestId 的短哈希；`attempt` 是同一 Pi 提示执行期间第几次调用适配器（含工具执行后的下一轮）；`http` 是该次适配器调用内观察到的第几次 HTTP 请求。一次 SDK 重试可能有多个 HTTP 请求。相邻事件用同一主机进程的单调时间 `monoMs` 相减，不跨设备相减。`at` 为 Unix 毫秒；`elapsedMs` 从本进程最近记住的该请求首事件算起；最多保留 256 个请求的起点，重启或淘汰后重新起算。

- `send_handler_validated → input_persisted → dequeued → turn_started`：进入发送处理器、完成输入持久化、队列取出、进入执行。校验/持久化和排队是不同的等待。恢复的旧消息可能只有后半段；重复发送不会多一次入队。
- 原生插话走 `steer_submitted → steer_consumed`。后者是 SDK 真正将该条消息纳入回合；下一次 provider attempt 才和该插话关联。它和正常取队列不是同一件事。
- `session_open_start/end → pi_prompt_start → context_transform_start/end → provider_adapter_start → payload_ready`：按发生的路径区分会话、上下文投影、SDK 及请求组装。payload ready **不是网络发送成功**。
- `http_request_created → http_send_headers → http_headers_received`：Node Undici 的实际请求创建、开始发头、收到响应头；仅关联该 provider origin 下的请求，非此传输/跨域重定向可能不提供这组点。`provider_response_headers` 为 SDK 的响应回调，记录 HTTP 状态码，不记录响应头内容。HTTP 发头到收头含网络和供应商等待，不能再据此拆成 DNS、TLS 或模型推理。
- `read_state_persisted_notified` 是主机已写入/通知“已读”，不是客户端绘制或模型理解正文。`first_content_delta` 是首个非空思考、文本或工具参数增量；`first_text_delta` 只认首个非空文本。无正文工具回合没有首正文时间。工具开始/结束按本轮 tool 序号配对。
- `model_stream_complete/failed/cancelled` 是模型消息结束。成功且 SDK 返回非零用量时附 `input/output/cacheRead/cacheWrite/totalTokens`。当前 OpenAI 兼容适配器的 input 已扣除缓存读写，不要再减 cacheRead；上下文实际输入为 input + cacheRead + cacheWrite，不能用含输出的 totalTokens 代替。供应商未提供细分时 SDK 可返回零；不把零当作缓存未命中的独立证据。
- `input_finished/failed/stopped → state_change_broadcast`：输入状态落定及主机发出状态通知；后者不证明客户端收到或已绘制。`voice_handoff_reserved` 是服务端接到并登记交接；`voice_chat_publication_notified` 是文字交付已通知；`voice_final_return_prepared` 是主机准备返回已完成的语音查询结果，仅记第一次。**不代表设备已经扬声播放。**

日志没有 prompt、正文、原始报错、密钥、URL 或用户设备名。开关的有效范围是启动它的进程；客户端显示、操作系统调度及上游推理内部仍需各自的真实信号，不能用主机时间线代替。
