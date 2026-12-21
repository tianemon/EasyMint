# EasyMint 品牌图标 · 定稿

以原版为基准，中缝收窄四分之一。这是 EasyMint 应用图标和品牌标志，不是聊天中的 Mint 头像，也不替换 MiBo 形象。

- 应用、官网、封面与视频中的应用磁贴：使用本目录定稿的黑底或白底 M。桌面三端默认白底，界面设置可独立启用黑底及旧版图标；Mac Dock 运行时使用所选配色，退出后显示包内白底。Linux 系统启动器使用白底默认图标。
- 手机端提供白底和黑底系统外观图标及 Android 单色图标层，配色由系统及启动器选择。
- 视频片头、片尾、角标等需要透明背景时：用「M-标志-白.svg」或「M-标志-黑.svg」；很小的角标使用「M-小尺寸.svg」。白底稿的黑色预览衬底不当作图标的一部分。
- `python3 scripts/gen-appicon.py --icns --mobile ../EasyMintMobile` 生成桌面和手机素材，官网和分享封面引用派生图标。不从旧安装包、历史成片或截图里提取品牌图标。
- Windows 快捷方式默认使用安装目录下的 `resources/EasyMint-icon-v3.ico`，黑底选项使用 `resources/EasyMint-icon-v3-dark.ico`。旧版 v2 是此前的黑底默认资源，更新时只迁移已知的 EasyMint 原快捷方式。只有图稿变更才换文件名；同时更新 `package.json` 的 Windows 资源映射和 `scripts/installer.nsh`，将确切的旧版资源路径加入可迁移范围，不重写用户自选图标、固定项或系统缓存。
- 旧版只归档于项目根目录的 `brand-history/old_icon.zip`（压缩包内只有 `old_icon.svg`），不用于打包或视频。

本目录只放 EasyMint 品牌图标原稿。Mint 聊天头像原稿独立于此，见 [assets/avatar/](../avatar/)。打包、官网和客户端继续使用各自位置的派生素材。
