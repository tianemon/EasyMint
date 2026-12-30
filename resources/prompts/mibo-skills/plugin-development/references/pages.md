# 页面与手动命令

`slots` 返回当前宿主支持的位置与 Lucide 图标。一个插件可有多个命令，每个命令可在多个位置登记。

- views 中声明 `{id,entry,operations,offline?,dialog?}`。entry 是独立 HTML 或 JS、TS、JSX、TSX 入口。operations 只列该界面需调用的包内操作 ID。offline 适用于可以完全在页面内工作的功能，dialog 适合小型操作。
- commands 中声明 `{id,openView}` 或 `{id,operation}`。前者打开指定页面，后者直接把入口上下文作为 input 调用操作，显示返回值。按实际入口声明输入字段。
- placements 中声明 `{slot,command,title?,icon?}`。title 默认取命令或插件标题。

| slot | 用户主动带入的上下文 |
| --- | --- |
| mibo.features | 桌面「更多」、手机「功能」，空对象 |
| mibo.settings | 插件设置内入口，空对象 |
| mibo.composer.actions | 当前输入框的 text，原草稿仍然保留 |
| mibo.message.actions | 选中消息的 text 与 messageRef |
| mibo.file.actions | file 对象中的 id 和 name，不自动读取文件内容 |

以剪辑插件为例，用户说“以后我发视频你帮我剪”时，可以只声明剪辑操作及其 tool。说“在功能里给我一个自己能用的剪辑页”时，声明页面、打开页面的命令和宫格入口。例如以下清单片段要求 ui.html 已实现剪辑交互。

```json
{
  "views": [{"id":"editor","entry":"ui.html","operations":["trim"]}],
  "commands": [{"id":"edit","openView":"editor"}],
  "placements": [{"slot":"mibo.features","command":"edit"}]
}
```

如果用户随后说“从宫格拿掉，点文件时再打开”，把该入口的 slot 改为 `mibo.file.actions`，页面从 context.file 取文件。保留原有工具和其他入口。write 提交 manifest 会替换整份清单，先读现有版本再改。停用整个插件会让对话工具也不可用。

页面只运行在独立的受限容器，不能拿到宿主通用 RPC、其他页面内容、主机路径或凭据。把样式、脚本、图像放进自身资源。HTML 直接内嵌，TSX 可 import 本地 CSS。页面内网络默认不可用，所需外部操作在已获授权的主机操作中实现。

等待 `const api=await window.mibo.ready()` 后可用 api.context、locale、dark、online。调用 `await api.call("操作ID",参数对象)` 获取结果，异常要显示原因。不要把离线编辑显示成已保存。api.onChange(fn) 监听主题与连接变化并返回取消订阅函数。api.onBack(fn) 可处理内部返回，返回 true 表示已处理，否则关闭页面。api.close() 关闭。不将页面状态自动写入对话。

不依赖 npm 的 TSX 使用 `mibo.ui.el` 创建 DOM，`mibo.ui.mount(...nodes)` 挂载到 app。支持原生标签、事件属性、函数组件、className 和 style。可直接用常规 JS 操作 DOM。用系统字体、主题色、留白和底色表达层级，布局兼容窄屏，避免给用户内容拼接 HTML。示例见 references/list-kit.json。

轻量提示只在操作进行时显示。用户点按钮就能完成的功能应直接给结果或错误。若窗口被通知换版，旧页面内容可以复制，继续调用需重新打开。
