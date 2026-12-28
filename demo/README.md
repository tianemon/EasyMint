# EasyMint 演示与视频

[官网互动入口](../docs/index.html)和[新手片分镜](film/gufa.cjs)共用这个子项目。开发时从仓库根执行以下命令。使用完整检出和已安装的桌面端依赖，包含 [versions.json](versions.json) 中的 Git 标签。自动化验证和取景默认使用 Playwright 的无头 Chromium，不自动选择系统 Chrome。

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

MiBo 插件管理使用 `demo/index.html?scene=window&reference=mibo-plugins`。桌面和手机示例共用 `guide/plugins.js` 的本地回执，管理开关、模式、版本和搜索不访问真实服务器。手机取景可用 `npm --prefix demo run mobile:stage -- --plugins`，版本由 `versions.json` 的 androidPlugins 指定。

生图设置使用 `demo/index.html?scene=window&reference=image-models` 加载完整模型设置页。示例凭据无效，操作只写内存。用包含生图开关的桌面版本取景时，`verify-image-models.cjs` 检查国内外供应商预设、密钥复用、开关与中转模型搜索。

在笔记、手账、记账的真实页面中，点调色板可切换生活记录、黑白极简、奶油自然、清透轻盈。笔记的橘子配图使用演示附件，手账有可翻阅的页面，月报从示例流水计算。演示用的提交回执和试贴由本地模拟服务提供。使用 `verify-paper-themes.cjs` 核对换肤、明细下钻、图片导出、版式、创作灵感和原稿保留。

`verify-paper-interactions.cjs` 检查亮暗主题、键盘聚焦、菜单首尾热区、卡片往返、月报回弹与明细滚动位置。在两端源码同时可用时，先运行 `node scripts/build-mibo-paper.mjs --check`，再运行 `node demo/mobile/verify-paper.mjs`。后者在触屏浏览器中加载手机实际离线编辑器与配对客户端，模拟本机写入失败、编辑器重开、重试及返回键。使用内存存储和模拟主机，不访问真实账号。真机 WebView、系统键盘和 SQLite 仍需在设备上验收。

MiBo 私聊生图演示使用 `demo/guide.html?scene=dispatch&sample=image`，可查看等待动效、成图预览，并在设置里切换独立配置和 EasyMint 配置。

桌面 MiBo 的「更多」提供 `demo/guide.html?scene=notes` 、`demo/guide.html?scene=journal` 、`demo/guide.html?scene=ledger` 和 `demo/guide.html?scene=library`。四页从实际聊天顶部进入，使用[同一份演示回执](guide/paper.js)和内存副本，可演示清单、提醒、局部留言、试贴与撤销。手机底部第三个「功能」页显示笔记、手账、记账、资料库四个入口。右上角「管理扩展」可单独启停。手机离线编辑器由桌面仓库的 `node scripts/build-mibo-paper.mjs` 生成，默认输出到同级 EasyMintMobile，传 `--check` 校验编辑器和同步代码。桌面取材沿用本页的 desktop 来源，手机用 `mobile:stage -- --paper` 选择 `androidPaper` 对应提交，沿用离线配对流程。旧手机原帧仍按原取材版本复现。

生图过程演示使用 `demo/guide.html?scene=compose&sample=image`，在完整对话里发送消息，查看随机点阵、成图和全屏预览。等待画布固定为桌面 320×180、手机 108×192，空间不足时等比缩小。每次调用随机选择椭圆、扫光、扇面或轻弧，同一次等待不换样式。只返回本地品牌示例图，不请求模型。`verify-image-generation.cjs` 检查普通动画与减少动态效果两种状态。

手机端开发版的单色主题与个人记录取景共用 `mobile:stage -- --paper`。从 MiBo 进入设置，核对浅色、深色和自动三档，再回聊天检查单行与多行气泡、输入框和底栏拖动。打开「功能」后，分别检查笔记、手账、记账及返回。手机内置编辑器在载入时由 `src/theme/paper.ts` 为默认主题提供手机色板，取景需保留应用提供的样式。原生玻璃和拖动回弹以安卓设备为准。

当前手机接力示例使用 Android 0.4.3 的整页原帧。古法对比属于已交付成片的历史素材，使用当时的 Android 0.4.1 原帧。桌面场景支持 `theme=light`、`theme=dark` 或 `theme=auto`，复用产品自身主题状态和配色。只读样板也包含当前设置页面。

## 从哪里改

| 内容 | 唯一维护入口 |
|---|---|
| 桌面和 Android 的取材版本 | [versions.json](versions.json)。预览别的版本可指定 `EM_SITE_RENDERER_REF` 或 `EM_MOBILE_REF` |
| 官网目录、图标、提示、轮播时长 | [scenes.json](scenes.json) 和 [catalog.mjs](catalog.mjs)。图标用 Lucide。构建更新首页标记块、互动入口和只读样板 |
| 原有互动示例和专题样板 | [interactive/](interactive/)，沿用星舟的派单、文件、差异、队列、搜索和便签示例 |
| 当前新手片 | [古法场景](guide/gufa.json)、[桌面工具回执](guide/development.js)、[双端时间线](film/gufa.cjs)、[画面合成](film/gufa-render.cjs)。首页“古法改版”使用同一批 Android 原帧 |
| 周六面包摊 | [guide/bakery.json](guide/bakery.json) 的文案、价格、设备名与六位码。[菜单](guide/menu.html)是可独立运行的示例作品 |
| 完整工作区 | [guide/start.js](guide/start.js) 启动对应版本的桌面 main 入口。[host.js](guide/host.js) 和 [responses.js](guide/responses.js) 提供内存状态和回执 |
| 取景 | [steps.mjs](studio/steps.mjs) 驱动场景，[perform.mjs](studio/perform.mjs) 处理连续输入、发送动画、回复和菜单操作。[capture.mjs](studio/capture.mjs) 输出完整 PNG、位置、文本及来源信息 |
| 手机 | [mobile/](mobile/) 的离线传输层和 Android 完整原帧。[phone.js](guide/phone.js) 在官网按步骤展示这些原帧 |
| 视频与配乐 | [guide.cjs](film/guide.cjs) 保留面包摊时间线。两片共用 [编码入口](film/encode.cjs)、[输入节奏](film/timing.cjs) 和 [字幕](film/subtitles.cjs)。[stage.cjs](film/stage.cjs) 处理镜头、蒙版及插值，[guide-render.cjs](film/guide-render.cjs) 编排画面，面包摊使用 [saturday.cjs](film/saturday.cjs) 的原配乐，古法使用 [含配乐、输入、点击和转场音效的完整混音](film/assets/gufa-soundtrack.m4a)。更换配乐时保留交互音效分轨，按 gufa.cjs 的输入、点击和点按时间复核成片。原画取自 [2D MiBo](characters/) 及[品牌目录](../assets/icon/) |
| 官网播放器、章节与 README | [首页](../docs/index.html) 的 demo-video、[脚本](../docs/assets/site.js)、[中文](../README.md)及[英文](../README.en.md)说明 |

## 更新和复用

1. 先选版本。当 `versions.json` 的 `desktop` 为 `worktree` 时，构建从当前检出的桌面端源码和资源生成未发布功能的预览，排除忽略文件。此时 `sources.json` 的 `revision` 是工作区基准提交。固定版本时将 `desktop` 设为对应的提交或标签，或用 `EM_SITE_RENDERER_REF` 临时指定，构建会从 Git 归档提取该版本。两种方式都使用临时目录，不切换工作区。校对生成的 `docs/demo/sources.json`。主项目依赖有变化时，同步核对目标锁文件和宿主接口。临时构建可用 `EM_DEMO_OUT` 指向独立空目录，此模式不改官网首页。
2. 新项目把业务数据放进独立场景文件。网页和视频使用同一组数据、操作及结果。真实产品一律使用完整页面，示例数据只注入服务边界。普通浏览器没有 Electron 原生子窗口，所以在 LinkBrowser 报告的实际视口中加载项目页面。官网只提供固定的菜单。古法的 HTML 由本机取景程序在浏览器中按固定路径提供，原项目源码不进入公开站点。
3. 旧专题保留可操作的原版组件示例。拍产品全界面时要使用 guide 的整页入口，不用专题拼装页面冒充真实客户端。新加场景更新目录、示例处理和对应测试。需要新镜头时，在 steps.mjs 里驱动真实按钮并等待可见回执。
4. 首次登录、部署、扫码、在别的设备上执行任务等操作均为演示。只使用测试账号信息和无效示例码，不要导入真凭据、个人目录或真实会话。示例中的模型答复经过编排。真实发布、远程操作、订阅和外发都不由这个项目执行。
5. 生成目录由构建维护，不直接修补 `docs/demo`。构建后检查桌面、触屏、重置、切换和加载失败。按新旧相同数据复核尺寸和真实 UI，重新定位改动过的按钮。播放器章节时间、海报、字幕和双语 README 随正式视频一起更新。

## 取景与导出

### 当前新手片「古法」

复现成片可直接使用归档内的 `工程/复现.zsh`。如果只改镜头、字幕或音乐，复用本片归档的两组原帧即可。用 `WORK` 表示仓库外的新工作目录，`TAKE` 指向归档内的 `工程`。下列命令从 EasyMint 根目录执行。

```sh
export EM_CAPTURE_DIR="${TAKE:?}/桌面原帧"
export EM_PHONE_DIR="$TAKE/手机原帧"
EM_FILM_DIR="${WORK:?}/proof" npm --prefix demo run proof -- --gufa
EM_FILM_DIR="$WORK/film" npm --prefix demo run film -- --gufa
```

重新取景时按以下顺序操作。

1. 指定 `EM_GUFA_REPO` 为获得授权的古法源目录，里面有 `web/index.html`、`android`。设置 `EM_GUFA_OUT="$WORK/gufa"`，运行 `npm --prefix demo run gufa:prepare`。只在仓库外创建两份独立副本。首版仅追加 [窄屏缺陷样式](studio/gufa-first-build.css)，修订版页面须与原版逐字节一致。不从原作复制证书、历史构建或用户数据。
2. 分别从两个副本的 `android` 目录用原项目的构建入口生成测试 APK。使用临时测试签名。设 `EM_GUFA_HTML="$EM_GUFA_OUT/initial/web/index.html"`、`EM_CAPTURE_DIR="$WORK/desktop"` 并导出，运行 `npm --prefix demo run capture -- --gufa`。程序从首次配置驱动到文件栏，输入的演示密钥始终遮罩。预览页面只通过 Playwright 本机拦截进入完整工作台。
3. 用隔离 Android 环境安装首版，打开古法的“分析演示”，保留报告全屏与横向拖动序列。用 `EM_DEMO_PACKAGE` 指向修订测试 APK，设置 `EM_MOBILE_OUT` 后运行 `npm --prefix demo run mobile:stage -- --gufa`，只在暂存目录给手机演示传输层注入这份文件。不要把测试构建或生成的 sample.json 放进官网、正式客户端或仓库。
4. 在离线 MiBo 中选中问题截图，用[原生输入取景器](mobile/input/README.md)输入 [gufa.json](guide/gufa.json) 的 `request` 后手动触发演示发送。分别取发送、接手、交付及长按保存回执。核对下载文件与修订 APK 一致，在隔离环境安装收到的文件，重跑同一报告并打开第四项。手机原帧按 [phoneKeys](film/gufa.cjs) 命名。界面换版时要重新测量位置，尤其是消息列表滚动与键盘收起。
5. 设置 `EM_PHONE_DIR` 后先复核素材，再运行 `npm --prefix demo run mobile:gufa` 生成官网分步对比资源。它使用 `img2webp` 合成原始滑动序列，浏览器开启减少动态效果时使用单帧。审核完成后将正式 MP4、JPG 和中英文 VTT 放到 `docs/assets/gufa-guide.*`，重新运行 `build` 和 `test`，核对章节、真实播放器和双语 README。

### 保留的面包摊案例

先将 `WORK` 设为仓库外的工作目录。取景、分镜和成片各用一个新目录。

```sh
test -n "${WORK:?请先设置 WORK}"
export EM_CAPTURE_DIR="$WORK/frames"
export EM_FILM_DIR="$WORK/preview"
npm --prefix demo run capture -- --film
npm --prefix demo run proof
export EM_FILM_DIR="$WORK/film"
npm --prefix demo run film
```

- `--film` 按 1400 × 900 逻辑尺寸、2 倍分辨率取整页连续帧。只补前半段或改价段可在新目录用 `npm --prefix demo run capture -- story sale`。不带参数生成旧版逐步取景样板，`--catalog` 生成官网目录样板，两种样板都不用于替代连续镜头。
- 每张桌面 PNG 和同名 JSON 是一组。坐标按逻辑像素记录。`clicks` 为 `[片内秒数, 原帧名称, x, y, 目标标签前缀]`。预览和导出检查输入前缀、原生发送动画、消息出现次序、落点与两次合计。遮挡、同名按钮和最终回执还要看实际画面。
- 镜头转场用完整页面做有共同参照物的移动和遮罩。桌面发送要采样 ChatPanel 自身的位置动画。手机新消息上移时，用相邻两张完整原帧中同一条消息的纵坐标差校准 `offsets`。手机整机合成后再统一调透明度，防止每次打字都叠一次深色机身。新项目改动文案或屏幕尺寸后须重测。
- `npm --prefix demo run proof` 会导出封面、逐镜预览和字幕。完整导出使用 Node、系统字体、Canvas 和 FFmpeg，默认生成 1080p、60 fps、H.264/AAC。可用 `FFMPEG` 指定已有程序。正式导出时以 `EM_PHONE_DIR` 指向原始 1080 × 2400 PNG；未指定时从随附的整页 WebP 生成预览。要重现中文字体，优先使用带苹方的 macOS。
- Android 端基于相邻的 EasyMintMobile 仓库。安装对应依赖后，设置 `EM_MOBILE_OUT`，运行 `npm --prefix demo run mobile:stage`，可用 `EM_MOBILE_REPO` 指定检出目录。它提取原始 App 和 screens，仅在临时工作区注入连接、配对回执与扫码数据，输出测试用 Metro 包，不安装、不签名、不发布。测试包禁止进入正式安装包。
- 用同版本的隔离 Android 测试客户端载入演示包，取 welcome、digits、paired、second、waiting、chat 和收起键盘的 ask、work、finished。两次扫码由测试传感器回调，空相机画面不入片。保留键盘时，用[原生输入取景器](mobile/input/README.md)从空草稿到整句逐字取 `type-0.png` 至 `type-N.png`，N 为 `bakery.json` 中 `request` 的码点数。点击真实发送按钮后依次取 posted、receipt、answered。只在取景时裁去系统栏。
- 全部手机原帧均为 1080 × 2400 PNG。核对后设置 `EM_PHONE_DIR`，用 `npm --prefix demo run mobile:frames` 刷新。[手机原帧](mobile/frames/) 中的输入动画由 WebP 工具 `img2webp` 生成，允许通过 `IMG2WEBP` 指定可执行文件。开启减少动态效果时网页使用单帧。[逐帧预览](mobile/takes/) 只供离线合成，不随站点发布。
- 面包摊仍可单独导出，保留在作品归档。官网只收当前主片，README 封面链接到同一个 #demo-video。不要提交测试安装包、缓存、原始录屏或临时构建，不自动上传和部署。

README 视频封面使用 [render-readme.mjs](render-readme.mjs) 生成。将 `EM_TAKE` 指向古法归档的工程目录后运行 `node demo/render-readme.mjs`。分享卡由 `node demo/render-share-cover.cjs` 从本地预览生成。

### 手机 HTML 附件

先运行 `npm --prefix demo run build` 生成共用菜单。设置仓库外的空目录 `EM_MOBILE_OUT` 后运行 `npm --prefix demo run mobile:stage -- --html`，使用 `androidHtml` 对应的完整手机页面。离线配对后发一条消息，点开回复里的 menu.html，点一个海盐卷和一个红豆包，合计应为 18 元。返回后长按文件卡片，保存的原件应与构建出的菜单相同。

技能管理演示使用 `demo/guide.html?scene=skills`。可切换内置技能、发现外部项目技能和恢复推荐配置。

项目插件与交互卡片演示使用 `demo/guide.html?scene=projectplugins`。可勾选文件、固定卡片，打开项目页面，或从设置管理示例工具。目录和回执为内存数据，不执行本机命令。
