# EasyMint 官网演示

[官网互动入口](../docs/index.html)和[新手片章节](film/gufa.cjs)共用这个子项目。开发时从仓库根执行以下命令。使用完整检出和已安装的桌面端依赖，包含 [versions.json](versions.json) 中的 Git 标签。自动化验证和取景默认使用 Playwright 的无头 Chromium，不自动选择系统 Chrome。

```sh
npm --prefix demo ci
npm --prefix demo run build
npm --prefix demo run serve
```

访问 [本地工作台](http://127.0.0.1:8794/#tour)、[新手片](http://127.0.0.1:8794/#demo-video) 和 [只读样板](http://127.0.0.1:8794/demo/reference.html)。`npm --prefix demo test` 会单独启动随机端口的本地预览，结束后关闭。旧命令 `node scripts/site-demo/build.mjs` 仍可使用。

局部验证可用 `npm --prefix demo test -- verify-session-search verify-ledger`，按文件名选择用例，扩展名可省略。不指定名称时才跑全套。常规用例依次连接同一台本机无头浏览器，每个脚本独立创建并关闭页面和上下文。需要特殊浏览器启动参数的用例保留独立实例。

优先复用已有的匹配环境。可把 `EM_PLAYWRIGHT_MODULE` 指向与本机无头浏览器配套的 Playwright 模块绝对路径。需要为本项目单独准备无头内核时，在安装依赖后执行 `node demo/node_modules/playwright-core/cli.js install --only-shell chromium`。只有在明确需要指定浏览器时才设置 `EM_CHROME`。

桌面会话搜索使用 `demo/guide.html?scene=chatsearch`。在「周六面包摊」的四份本地示例中搜索标题、用户输入和最终答复，点选结果可打开会话并定位到原文。搜索窗口和消息筛选使用桌面应用源码。运行 `verify-session-search.cjs` 可检查亮暗主题、窄窗口、键盘选择与跳转。

MiBo 独立插件页面使用 `demo/guide.html?scene=plugins`。从真实桌面「更多」打开清单整理，再返回试单位换算。两份 HTML 均由主机编译器从[插件示例](../app/main/services/mibo-packages/examples.ts)构建。离线回执只处理示例数据，不装包、不运行主机命令。手机 `--plugins` 的「功能」页共享这些示例。

运行 `verify-surface-levels` 检查桌面浅色和深色主题，用真实项目输入框、模型和思考等级列表、MiBo 设置表单及记账页面核对一级、二级、三级底色。运行 `verify-secondary-surfaces` 检查会话和消息右键菜单、删除确认、项目迁移、连接手机、定时任务及导入弹窗。运行 `verify-model-picker` 检查模型列表对齐和子菜单避让。

桌面端 `demo/guide.html?scene=dispatch&sample=mibo-editors` 使用本地示例记忆和工作规则。运行 `verify-mibo-editors` 验证展开、收起、草稿保留和取消。手机在「个性化设置」里检查相同操作。

手机头像与形象用 `EM_MOBILE_OUT` 指定仓库外的空目录，运行 `npm --prefix demo run mobile:stage -- --portraits`。使用与 `androidPortraits` 匹配的 Android 原生工程。配对示例主机，点击聊天头像换成黑白教师，在个性化设置打开聊天动作，预览猫娘并关闭，确认形象仍为活力。再次选猫娘并应用，开启头像跟随形象，关闭后应恢复黑白教师。演示使用内存偏好和模拟主机，仅用内置头像。

手机音色试听使用仓库外的空目录设置 `EM_MOBILE_OUT`，运行 `npm --prefix demo run mobile:stage -- --voice`。在 MiBo 设置的「本机语音 → 音色」中试听知夏和破晓，确认选中项仍为云舒。收起列表停止播放。该场景使用 `androidVoice` 对应的完整手机端和内置样音，语音偏好仅存于演示进程内存，无需密钥。

MiBo 插件管理使用 `demo/index.html?scene=window&reference=mibo-plugins`。桌面和手机示例共用 `guide/plugins.js` 的本地回执，管理开关、模式、版本和搜索不访问真实服务器。手机取景可用 `npm --prefix demo run mobile:stage -- --plugins`，版本由 `versions.json` 的 androidPlugins 指定。

生图设置使用 `demo/index.html?scene=window&reference=image-models` 加载完整模型设置页。示例凭据无效，操作只写内存。用包含生图开关的桌面版本取景时，`verify-image-models.cjs` 检查国内外供应商预设、密钥复用、开关与中转模型搜索。

在笔记、手账、记账的真实页面中，点调色板可切换生活记录、黑白极简、奶油自然、清透轻盈。笔记的橘子配图使用演示附件，手账有可翻阅的页面，月报从示例流水计算。演示用的提交回执和试贴由本地模拟服务提供。使用 `verify-paper-themes.cjs` 核对换肤、明细下钻、图片导出、版式、创作灵感和原稿保留。

`verify-paper-creation.cjs` 覆盖空白新稿、分组移动与拖放、手账模板、照片替换、PNG 导出、换版和撤销。`verify-paper-interactions.cjs` 检查亮暗主题、键盘聚焦、菜单首尾热区、卡片往返、月报回弹与明细滚动位置。在两端源码同时可用时，先运行 `node scripts/build-mibo-paper.mjs --check`，再运行 `node demo/mobile/verify-paper.mjs`。后者在触屏浏览器中加载手机实际离线编辑器与配对客户端，模拟本机写入失败、编辑器重开、重试及返回键。使用内存存储和模拟主机，不访问真实账号。真机 WebView、系统键盘和 SQLite 仍需在设备上验收。

MiBo 私聊生图演示使用 `demo/guide.html?scene=dispatch&sample=image`，可查看等待动效、成图预览，并在设置里切换独立配置和 EasyMint 配置。

桌面 MiBo 的「更多」提供 `demo/guide.html?scene=notes` 、`demo/guide.html?scene=journal` 、`demo/guide.html?scene=ledger` 和 `demo/guide.html?scene=library`。四页从实际聊天顶部进入，使用[同一份演示回执](guide/paper.js)和内存副本，可演示清单、提醒、局部留言、试贴与撤销。手机底部第三个「功能」页显示笔记、手账、记账、资料库四个入口。当前手机版从右上角或 MiBo 设置进入同一个「插件管理」页，在「内置功能」中单独启停。手机离线编辑器由桌面仓库的 `node scripts/build-mibo-paper.mjs` 生成，默认输出到同级 EasyMintMobile，传 `--check` 校验编辑器和同步代码。桌面取材沿用本页的 desktop 来源，手机用 `mobile:stage -- --paper` 选择 `androidPaper` 对应提交，沿用离线配对流程。旧手机原帧仍按原取材版本复现。

生图过程演示使用 `demo/guide.html?scene=compose&sample=image`，在完整对话里发送消息，查看随机点阵、成图和全屏预览。等待画布固定为桌面 320×180、手机 108×192，空间不足时等比缩小。每次调用随机选择椭圆、扫光、扇面或轻弧，同一次等待不换样式。只返回本地品牌示例图，不请求模型。`verify-image-generation.cjs` 检查普通动画与减少动态效果两种状态。

手机端开发版的单色主题与个人记录取景共用 `mobile:stage -- --paper`。从 MiBo 进入设置，核对浅色、深色和自动三档，再回聊天检查单行与多行气泡、输入框和底栏拖动。打开「功能」后，分别检查笔记、手账、记账及返回。手机内置编辑器在载入时由 `src/theme/paper.ts` 为默认主题提供手机色板，取景需保留应用提供的样式。原生玻璃和拖动回弹以安卓设备为准。

当前手机接力示例使用 Android 0.4.3 的整页原帧。古法对比属于已交付成片的历史素材，使用当时的 Android 0.4.1 原帧。桌面场景支持 `theme=light`、`theme=dark` 或 `theme=auto`，复用产品自身主题状态和配色。只读样板也包含当前设置页面。

## 从哪里改

| 内容 | 唯一维护入口 |
|---|---|
| 桌面和 Android 的取材版本 | [versions.json](versions.json)。预览别的版本可指定 `EM_SITE_RENDERER_REF` 或 `EM_MOBILE_REF` |
| 官网目录、图标、提示、轮播时长 | [scenes.json](scenes.json) 和 [catalog.mjs](catalog.mjs)。图标用 Lucide。构建更新首页标记块、互动入口和只读样板 |
| 原有互动示例和专题样板 | [interactive/](interactive/)，沿用星舟的派单、文件、差异、队列、搜索和便签示例 |
| 当前新手片 | [古法场景](guide/gufa.json)、[桌面工具回执](guide/development.js)、[双端时间线](film/gufa.cjs)。首页“古法改版”使用同一批 Android 原帧 |
| 周六面包摊 | [guide/bakery.json](guide/bakery.json) 的文案、价格、设备名与六位码。[菜单](guide/menu.html)是可独立运行的示例作品 |
| 完整工作区 | [guide/start.js](guide/start.js) 启动对应版本的桌面 main 入口。[host.js](guide/host.js) 和 [responses.js](guide/responses.js) 提供内存状态和回执 |
| 手机 | [mobile/](mobile/) 的离线传输层和 Android 完整原帧。[phone.js](guide/phone.js) 在官网按步骤展示这些原帧 |
| 共享时间线 | [面包摊](film/guide.cjs)、[古法](film/gufa.cjs)、[输入节奏](film/timing.cjs) 供官网章节、移动端动画和交互测试复用。视频专用工程独立维护。 |
| 官网播放器、章节与 README | [首页](../docs/index.html) 的 demo-video、[脚本](../docs/assets/site.js)、[中文](../README.md)及[英文](../README.en.md)说明 |

## 更新和复用

1. 先选版本。当 `versions.json` 的 `desktop` 为 `worktree` 时，构建从当前检出的桌面端源码和资源生成未发布功能的预览，排除忽略文件。此时 `sources.json` 的 `revision` 是工作区基准提交。固定版本时将 `desktop` 设为对应的提交或标签，或用 `EM_SITE_RENDERER_REF` 临时指定，构建会从 Git 归档提取该版本。两种方式都使用临时目录，不切换工作区。校对生成的 `docs/demo/sources.json`。主项目依赖有变化时，同步核对目标锁文件和宿主接口。临时构建可用 `EM_DEMO_OUT` 指向独立空目录，此模式不改官网首页。
2. 新项目把业务数据放进独立场景文件。网页和视频使用同一组数据、操作及结果。真实产品一律使用完整页面，示例数据只注入服务边界。普通浏览器没有 Electron 原生子窗口，所以在 LinkBrowser 报告的实际视口中加载项目页面。官网只提供固定的菜单。古法的 HTML 由本机取景程序在浏览器中按固定路径提供，原项目源码不进入公开站点。
3. 旧专题保留可操作的原版组件示例。拍产品全界面时要使用 guide 的整页入口，不用专题拼装页面冒充真实客户端。新加场景更新目录、示例处理和对应测试。
4. 首次登录、部署、扫码、在别的设备上执行任务等操作均为演示。只使用测试账号信息和无效示例码，不要导入真凭据、个人目录或真实会话。示例中的模型答复经过编排。真实发布、远程操作、订阅和外发都不由这个项目执行。
5. 生成目录由构建维护，不直接修补 `docs/demo`。构建后检查桌面、触屏、重置、切换和加载失败。按新旧相同数据复核尺寸和真实 UI，重新定位改动过的按钮。播放器章节时间、海报、字幕和双语 README 随正式视频一起更新。

## 官网手机素材与封面

在相邻 EasyMintMobile 仓库安装依赖后，设置仓库外的空目录 `EM_MOBILE_OUT`，运行 `npm --prefix demo run mobile:stage` 准备隔离的测试包。用[原生输入取景器](mobile/input/README.md)获取完整原帧。核对后将 `EM_PHONE_DIR` 指向原帧，运行 `npm --prefix demo run mobile:frames` 更新面包摊资源，或运行 `npm --prefix demo run mobile:gufa` 更新古法对比。使用 `img2webp` 合成动画，保留减少动态效果时需要的静态帧。独立预览帧仅在指定仓库外的 `EM_TAKES_DIR` 时另行输出。

README 视频封面使用 [render-readme.mjs](render-readme.mjs) 生成。将 `EM_TAKE` 指向古法归档的工程目录后运行 `node demo/render-readme.mjs`。分享卡由 `node demo/render-share-cover.cjs` 从本地预览生成。

### 手机 HTML 附件

先运行 `npm --prefix demo run build` 生成共用菜单。设置仓库外的空目录 `EM_MOBILE_OUT` 后运行 `npm --prefix demo run mobile:stage -- --html`，使用 `androidHtml` 对应的完整手机页面。离线配对后发一条消息，点开回复里的 menu.html，点一个海盐卷和一个红豆包，合计应为 18 元。返回后长按文件卡片，保存的原件应与构建出的菜单相同。

技能管理演示使用 `demo/guide.html?scene=skills`。可切换内置技能、发现外部项目技能和恢复推荐配置。

项目插件与交互卡片演示使用 `demo/guide.html?scene=projectplugins`。可勾选文件、固定卡片，打开项目页面，或从设置管理示例工具。目录和回执为内存数据，不执行本机命令。

### 跨端项目卡片

桌面演示使用 `projectplugins` 场景。手机 App 和移动网页共用卡片状态与传输逻辑，修改 `resources/em-mobile-web/src/core/project-cards.ts` 后运行 `node scripts/sync-project-cards.mjs`，用 `--check` 检查两个仓库的一致性。移动网页用 `npm --prefix resources/em-mobile-web run test:browser` 验证真实消息列表里的卡片操作、回执与旧版本回退。

### MiBo 联网方式

桌面场景 `demo/index.html?scene=window&reference=mibo-network` 加载正式主机设置组件，使用离线配对和模拟开关。定向运行 `verify-mibo-network` 检查主机连接、联网方式、设备列表和本机权限分组，核对开关对齐、部署切换、地址菜单、配对与帮助浮层。手机用 `mobile:stage -- --network` 取对应版本的主机卡片。检查断开和重连时，聊天输入框的附件加号始终可见，提示语「给 MiBo 发送消息...」位置不变。在 MiBo 设置核对聊天动作、自动整理记忆的开关右对齐，昵称可点按编辑，私下称呼默认隐藏，模型和音色无需展开即可选择。演示不连接公共中继。

### 桌宠动作试演

打开 `demo/index.html?scene=window&reference=mibo-pet&theme=light`，开启桌面常驻，点更换形象、动作试演。这里直接加载产品的桌面设置和 3D 角色，特效限制在预览框内。切换 `theme=dark` 可看暗色。当前工作树用 `verify-mibo-actions` 验证切换角色、道具与编排、关闭回收。
