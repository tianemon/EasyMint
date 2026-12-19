# EasyMint 官网互动工作台与只读样板

- 官网 /#tour 只有一个可操作的 HTML 工作台。桌面左侧分「可互动」「静态展示」两组，窄屏为两排可横滑的目录。两组共用同一个桌面窗口。底部只控制播放、暂停和重置。画面按 v1.8.0 主窗口默认 1400 × 900 布局，网页只等比例缩放整个窗口。首次操作后暂停自动切换；启用了「减少动态效果」的设备默认暂停。
- /demo/reference.html 是独立的只读界面样板，不是官网的第二套体验。它共用工作台的正式版组件、演示桥、字体和示例数据，加收部署确认、设备授权等固定状态，用于对照发版时的 UI。样板不在官网主导航，且标了不索引。
- 工作台的设备、项目、聊天、余额和供应商设置均用示例数据，不连接设备、不运行 SSH、不发送模型请求。附件选择只显示名称，不读取或上传内容。请勿输入真实密钥。
- 重置清除体验状态；如果界面异常，重置或改选左侧功能会重载工作台。

## 跟随软件版本更新

1. 从仓库根运行 node scripts/site-demo/build.mjs。默认以标签 v1.8.0 的 renderer 编译，工具箱和产物菜单采用当前源码，避免演示已下线的操作；试新版可执行 EM_SITE_RENDERER_REF=<tag-or-commit> node scripts/site-demo/build.mjs，不会改动桌面客户端源码。
2. 看 /demo/reference.html 对照新版样式。新版如果增减了桌面宿主接口，更新 bridge.js 的示例实现，而不是维护两份界面。不要手工修改 docs/demo/ 生成文件。
3. 用 python3 -m http.server 8794 --bind 127.0.0.1 --directory docs 启动本地预览。运行以下浏览器验收，可用 EM_PLAYWRIGHT_MODULE、EM_CHROME、EM_DEMO_URL 指定依赖、浏览器和地址。

   - node scripts/site-demo/verify.cjs：项目创建、MiBo 部署配对、文件与附件、钉住、输入和模型、搜索和会话产物。
   - node scripts/site-demo/verify-reel.cjs：单工作台、轮播、草稿、窄屏和异常后的重置／切换。
   - node scripts/site-demo/verify-reference.cjs：逐帧样板加载、只读限制和固定状态。
   - node scripts/site-demo/verify-scale.cjs：在五种网页宽度下检查两个页面的完整画布、比例和无溢出。
   - node scripts/site-demo/verify-scroll.cjs：验证切换 MiBo 场景不抢焦点、不移动官网外层页面。

   - node scripts/site-demo/verify-showcases.cjs：功能分组、后台派单与主题追问、文件差异与撤销、消息队列、静态场景和窄屏切换。

## 更新分享封面

启动本地预览后运行 node scripts/site-demo/render-share-cover.cjs。封面使用 MiBo 的后台任务样板和现有图标，输出 docs/assets/og.jpg。可提供一个输出路径先预览，替换正式封面后同步更新首页的 og:image 缓存版本。
