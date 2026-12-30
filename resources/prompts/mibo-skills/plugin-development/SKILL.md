---
name: plugin-development
description: 在 MiBo 主机编写、导入、测试和维护多工具插件包、独立功能页面、随包技能与后台服务。
---

# 开发 MiBo 插件

根据用户想保留的能力选择交付形态。简单的持久脚本可直接用 `register_tool` 保存 CLI。需要一起启停、升级的多个操作，或要在手机和桌面提供固定入口时，可用 `plugin_project` 管理一个插件包。只处理一次数据时也可以直接使用已有能力。

`plugin_project` 的参数是 `{action,input}`。例如 `{"action":"inspect","input":{"id":"list-kit"}}` 返回已安装版本与修订。创建或修改草稿用 `write`，从草稿生成候选用 `build`，也可用 `import` 引用附件。构建不会执行插件。测试会运行实际代码，安装会在指定主机登记并按配置加载，命令和 Node 程序以 MiBo 服务账号运行。只使用已获授权、来源可信的代码和依赖。

创建时按用户想怎样使用插件选择入口。用户明确要显示或隐藏时按原意配置。只交给 MiBo 调用的工具或后台服务可省略 `placements`。用户需要手动打开的页面或可直接执行的动作，才在 `manifest.placements` 中加入 `mibo.features`。只在选中文件或消息时才有意义的操作，挂到相应菜单即可。更新时保留未要求改变的入口，别把示例的宫格图标带进后台插件。

构建和导入返回的 `featureCommands` 是候选的宫格命令，空数组表示无宫格入口。安装后结合 `receipt.featureCommands` 和 `receipt.enabled` 核对。用户要界面时检查入口能打开可操作的页面，只有图标或命令回执不能证明界面已经做好。

把结构化业务操作写一次。对话工具和界面按钮可以引用同一操作，各自传入需要的参数。页面在独立容器运行，界面点击不经过对话。微信和 QQ 可以通过同一份工具工作，不能展示这些应用内页面。

已有文件可用 `fileIds` 或 `baseDigest` 直接引用，修改一处时只传改动文件。工具回执中的草稿修订、安装修订、候选摘要各管一件事。冲突时先看当前版本，保留他人已写入的修改。安装回执能说明工具的加载状态，不能证明某台离线设备已经打开页面。运行结果、外发和保存分别以真实回执为准。

## 按需查阅

用 `read_skill` 传 `skillId:"builtin/plugin-development"` 和所需的 `file`。

- `references/contract.md` 包含各项操作的输入、返回值、加载选项、依赖和服务生命周期。
- `references/pages.md` 说明宿主位置、页面通信、无依赖 TSX 控件和离线行为。
- `references/text-count.json` 是只供 MiBo 调用的字符统计工具包，不显示宫格图标。
- `references/list-kit.json` 是可导入的完整多文件示例，包含去重、计数、页面、测试和 Skill。
- `references/units.json` 是只含离线 HTML 的单位换算示例，不声明模型工具。
