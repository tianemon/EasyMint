# Android 输入取景

只在独立 Android 模拟器、离线演示构建和空白 MiBo 对话内使用。默认用仓库已有整页帧即可预览，不运行本工具。更新手机版本或改动手机指令后再重新取景。

取景器是独立测试包，目标为自身。它用 Android 的输入动作修改真实客户端的空白输入框，逐步核对原生文本，保存完整屏幕到测试包的私有目录，到最后一个字就停下。它不点击发送。输入使用 Unicode 码点，服务端只用 [离线传输](../fixture.js)。

1. 用开发机已有 Android SDK 和独立的临时调试签名构建 `AndroidManifest.xml`、`TypeTake.java`，以测试包形式安装到本次隔离模拟器。不要使用发布签名。先在模拟器上打开演示版 MiBo 的空白输入框，确认软键盘可见并收起系统权限询问。拍摄古法时先选择本次的首版问题截图。
2. 从仓库根目录执行下列命令。`ANDROID_SERIAL` 必须指定本次模拟器，`EM_PHONE_DIR` 指向新的原帧目录。若用了独立 ADB 服务，命令需带上相同的服务端口。
3. 顺序检查每个完整原帧。输入动作的回执可能比屏幕先到，如相邻帧意外重复或跳字，增加绘制等待时间再取。键盘和消息的放大取景在合成器内完成。
4. 实际点击发送，依次取发送气泡、MiBo 交办和结果三张原帧。再用同组离线数据取收起键盘的三个状态。确认回执、较长文字换行和数字。结束后回收本次模拟器及测试包。

```sh
# 拍摄面包摊时把 gufa.json 换成 bakery.json。
copy=$(node -p 'Buffer.from(require("./demo/guide/gufa.json").request).toString("base64")')
adb -s "${ANDROID_SERIAL:?}" shell am instrument -w -e copy "$copy" app.easymint.demo.typing/.TypeTake
```

成功后按返回的 `frames` 数量从零开始读取本次文件。以下以第一张为例。

```sh
adb -s "${ANDROID_SERIAL:?}" exec-out run-as app.easymint.demo.typing cat files/type-0.png > "${EM_PHONE_DIR:?}/type-0.png"
```
