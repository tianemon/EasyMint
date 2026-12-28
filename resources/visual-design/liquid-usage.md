# Liquid Glass integration

**安卓原生 App 以 EasyMint Android 的 MintLens 为主参考。** 新建项目中的播放器和 `showcase-mobile.html` 是可交互的网页样片。它们能说明形状、排版、手势和选中反馈，不能证明手机上的帧率或原生材质效果。即使选了手机尺寸，导出的 HTML 仍在浏览器里运行。

## 先按实际目标选实现

| 目标 | 首选实现 | 约束与回退 |
| --- | --- | --- |
| 安卓原生 App，包括 React Native、Compose 和 Flutter 的 Android 宿主 | API 33 及以上、硬件加速可用时，采用 MintLens 的 Kotlin 视图、RenderNode、RenderEffect 和 AGSL RuntimeShader | 低版本、无可用背景目标或性能不足时，用系统模糊、半透明底或实色底，明确回退后不含折射与色散。不要为玻璃单独嵌入 WebView。 |
| iOS 原生 App | 优先系统玻璃。Expo 项目可按当前 SDK 支持情况选择 `expo-glass-effect`，显式指定主题 | 未满足运行条件时用 BlurView 或不透明底。系统玻璃与 Android 的 AGSL 参数没有一一对应关系。 |
| 鸿蒙原生 App | 按目标 SDK 评估平台材质或原生着色器 | 这里不提供已验证的鸿蒙折射实现。可先用磨砂并说明差异。 |
| Web / Electron，包括手机浏览器 | 模板使用 WebGL 2 预览。背景可直接绘制时优先复用已有纹理 | 背景来自真实 DOM 时，重新采集长列表、流式文字和图片可能卡顿、延迟或错位。保留低成本磨砂回退。 |

## 安卓接入入口

在项目的 `.easymint/design/` 下，`PORTING.md` 与 `scene-contract.json` 说明技术路线，`native-tokens.json` 记录当前选中的材质。需要源码时使用 `set_project_design(output: liquid-kit)`，所有相对路径均从生成的设计目录开始。

安卓参考取自 EasyMintMobile 的 `modules/mint-lens`、`src/components/LensBackdrop.tsx`、`Glass.tsx`、`Composer.tsx`、`AppearanceSlider.tsx` 和 `src/theme/appearance-jelly.ts`。本次对照版本为 `40d10180443e`，使用 Expo SDK 58 和 React Native 0.88.2。

1. 已有 Expo 本地模块支持的项目可把整个 `mint-lens/` 复制到目标项目的 `modules/mint-lens/`。保留许可证。已有同名模块时对照合并，避免重复注册。按[Expo 本地模块说明](https://docs.expo.dev/modules/get-started/)重建原生应用，单独刷新 JS 不会注册新 Kotlin 视图。
2. 看 `mint-lens/android/src/main/java/em/lens/LensModule.kt`。其中保留了原生玻璃、投影和光学计算，删去了与材质无关的键盘、下拉和内容遮罩注册。模块需要 `android/src/main/assets/em-liquid-material.agsl` 和 `em-liquid-app.json`，两份文件在包里已按真实读取名称放好。
3. `mint-lens/LensBackdrop.tsx` 是原生视图绑定。`mint-lens/LiquidSurface.tsx` 是为模板整理的接入示例，接受宿主的颜色、半径、主题和降级偏好。`mint-lens/appearance-jelly.ts` 是拖动形变和回弹的计算函数。模块依赖 React Native、Expo Modules 和 expo-blur，原生接入需在目标工程自行验证依赖版本。
4. 原生 Kotlin 或 Compose 项目可移植 `LensView` 的取景与绘制逻辑、`CastShadeView` 和 `Optics`，用实际 View 引用替代 Expo 的 `targetTag` 解析。Flutter 项目需要 Android 原生视图或等价的图层实现。先确认真实背景可以被目标原生视图采集，独立 Surface 的内容需要单独验证。

平铺的 `liquid-android-reference.kt`、`liquid-material.agsl` 和 `liquid-app-preset.json` 是兼容旧项目的同源入口。接入时使用目录版即可，不要把两套 Kotlin 文件一起编进同一个应用。

### 最小接入示例

示例假设文件放在 `modules/mint-lens/` 内。宿主传入真实列表、输入控件和主题色。输入框自行处理键盘与安全区，切换效果时只改 `finish`。

```tsx
import { useRef, type ReactNode } from 'react';
import { StyleSheet, View, type ViewInstance } from 'react-native';
import { BlurTargetView } from 'expo-blur';
import { LiquidSurface } from './LiquidSurface';

export function ComposerExample(props: {
  list: ReactNode;
  field: ReactNode;
  theme: 'light' | 'dark';
  finish: 'clear' | 'frosted';
  frostColor: string;
  fallbackColor: string;
  reduceTransparency: boolean;
}) {
  const target = useRef<ViewInstance | null>(null);
  return (
    <View style={{ flex: 1 }}>
      <BlurTargetView ref={target} style={StyleSheet.absoluteFill}>
        {props.list}
      </BlurTargetView>
      <LiquidSurface
        role="composer" radius={24} target={target}
        theme={props.theme} finish={props.finish}
        frostColor={props.frostColor} fallbackColor={props.fallbackColor}
        reduceTransparency={props.reduceTransparency}
        style={{ position: 'absolute', left: 16, right: 16, bottom: 16, minHeight: 52 }}>
        {props.field}
      </LiquidSurface>
    </View>
  );
}
```

需要确认镜片所在窗口允许硬件加速。如果明确不支持，将 `allowLens` 设为 `false`。`fallbackColor` 取足够清晰的实色，`frostColor` 取与当前主题匹配的雾色。示例使用固定的 16 dp 边距，实际页面应由布局和系统安全区决定。

## 先选控件，再选光学分支

| 控件与参考位置 | 开关 | 背景和轮廓 |
| --- | --- | --- |
| 聊天输入卡，`Composer.tsx` 和 `MiBoComposer.tsx` | `composerOptics=true`，`composerCastShade=true`。后者在绑定层传给 `composerContour` | 圆角 24 dp。先模糊 2.5 dp 再折射。浅色采用灰色侧边、上缘局部回光和独立柔影。 |
| 圆形悬浮按钮，`NewSessionFab.tsx` 和 `ChatJumpButton.tsx` | `composerOptics=true`，不启用输入卡专用轮廓 | 半径为直径的一半，模糊 2.5 dp。沿用增强折射，不加输入卡的整套阴影。 |
| 外观选中滑块，`AppearanceSlider.tsx` | `selection=true`，传真实轨道和主题 | 直接在轨道设置 RuntimeShader。每次绘制前把滑块实际的平移、缩放边界映射到轨道坐标，只在边界或主题变化时更新，不再叠模糊。 |
| 顶部导航背景，`NavigationBarBackdrop.tsx` | `radius=0`，不开启共享增强 | 8 dp 模糊，跳过曲面折射。普通静态容器不需要持续取景。 |

### 取景、前景和阴影

- 取景目标与玻璃是兄弟图层。比如在 Expo 中把列表放入 [BlurTargetView](https://docs.expo.dev/versions/v58.0.0/sdk/blur-view/)，把引用传给玻璃。采样树不能包含镜片自身或其前景。滑块是例外，它把效果施加在包含图标和文字的轨道上，滑块本身是另一个不接触摸的同级视图。
- 输入卡和圆钮按屏幕坐标差定位。背景四周各多采样 26 dp，在 RenderNode 内绘制，输出裁回控件范围。`createChainEffect(lens, blur)` 的顺序为先模糊、后折射，见 [Android RenderEffect](https://developer.android.com/reference/android/graphics/RenderEffect)。RuntimeShader 需要 API 33 及以上。
- 光学层不接收触摸。正文、输入框和按钮在上方保持清晰。原生折射成功时关闭额外的 SVG 描边和整面高光，避免产生第二道边和白底。只在浅色输入卡外放独立的 CastShadeView，上侧和左右各留 1 dp、下侧留 8 dp，不改变命中区。
- 轨道要保留原生节点，使用 `collapsable={false}`。安卓外观选择器的轨道高 54 dp、内边距 4 dp、初始滑块高 46 dp，上下各为形变预留 13 dp。滑块半径随实际尺寸变化，取短边的一半。卸载或更换目标时清理原有 RenderEffect。

### 为什么直接读取 JSON 会偏弱

`em-liquid-app.json` 是输入。`Optics.makeShader` 在共享光学分支中进一步调整了六个数值。`liquid-optics.json` 和 `native-tokens.json` 的 `material.android.resolvedOverrides` 是调整后的参考结果。下表中的边缘强度是着色器输入，不能当成线条的不透明度直接绘制。

| 参数 | JSON 基础值 | Kotlin 调整 | 共享分支实际输入 |
| --- | ---: | --- | ---: |
| `travel` 折射行程 | 0.86 | 乘 2.5 | 2.15 |
| `rimStrength` 边缘折射 | 0.23 | 乘 2.5 | 0.575 |
| `dispersion` 色散 | 0.006 | 乘 5 | 0.030 |
| `rimDispersion` 最外沿色散 | 0.002 | 乘 8 | 0.016 |
| `darkEdge` 侧面暗边 | 0.26 | 下限 0.72 | 0.72 |
| `brightEdge` 上下亮边 | 0.24 | 下限 0.82 | 0.82 |

**只应用一次。** 原生模块直接读取原始 JSON。`material.liquidGlass` 给需要自行移植的实现查看最终值，不能再把它写回原生输入。折射率 `ior` 保持 1.5。

- 倒角宽度为实际高度的 0.115 倍。基础折射宽度为倒角宽度的 1.36 倍，侧向影响平滑增至 1.3 倍。共享分支向内展开折射区 1.30 倍、色散区 1.50 倍。色散的红蓝偏移单独计算。输入卡和滑块在带内额外增加 25% 的渐消位移。中心保持原采样位置。
- 侧边与水平边通过法线方向分配权重，边缘中心为 0.4 dp，基础宽度为 0.2 dp。浅色输入卡和滑块使用 0.13 dp 的侧边轮廓，根据背景亮度调整灰度，两端在各自轴长的四分之一内渐隐。下沿亮度减弱并向内扩散，上沿局部回光在圆角前收住。
- 安卓浅色共享材质包含 5.5% 的烟青调色和低强度阴影。它属于原生光学基底。两种透明度都使用同一基底，不能用额外的白色面板代替边缘高光。

## 透明度与性能

播放器示例的「全透明」和「半透磨砂」是模板的两种展示设置。磨砂层不透明度分别为 0 和 0.5，切换时只改变该层。保留同一底图、折射、色散、选中位置与播放状态。安卓原生 App 的界面没有因此新增这两个设置。示例组件由项目传入固定磨砂色，复用相同的原生模糊和镜片，不额外采集第二份背景。

在安卓端，普通 LensView 复用 RenderNode，动态状态下用约 33 毫秒的延迟请求重绘。`freezeSampling` 可在背景稳定、尺寸与半径一致时复用已有内容，恢复后重新取景。滑块单独由原生绘制前回调跟随位置，不需要每帧传输背景到 JS。33 毫秒是调度间隔，不是帧率保证。

## Web 接入与验收

浏览器内使用 `liquid-webgl.ts`、`liquid-material-source.ts`、`liquid-template-preset.json`、`liquid-optics.json` 和 html2canvas 1.4.1。布局完成后调用 `mountLiquidWebGL(root)`，卸载时调用返回的清理函数。已有背景纹理时可通过 `frameSource` 提供。不要在原生 App 中打包这套 DOM 取景路径。

- WebGL 2 使用同一 AGSL 源码转换出的 GLSL 和上表的增强值。播放器与导航长条借用输入卡轮廓，圆钮采用悬浮按钮分支，选中胶囊采用滑块分支。浏览器用同一份内容纹理映射滑块，图标在前景，外投影由 CSS 承担。安卓直接作用于真实轨道，输入卡投影由原生独立绘制。
- 网页基础采样模糊为 0.2 CSS 像素，安卓输入卡和圆钮为 2.5 dp，滑块不加模糊。网页没有模拟 Android 的完整合成管线，不能把二者当成逐像素一致。预设里的演示画幅和滚动位置不覆盖项目布局。
- 用浅底、深底、文字、色块交界和连续滚动检查四边、圆角与反光。固定同一位置切换透明度时，底层折射图应保持一致。网页无 WebGL 2 时回退磨砂，减少透明度时使用不透明表面。
- 上机验收分别检查输入焦点、键盘升降、安全区、快速拖动、长列表滚动、流式更新、主题切换、失焦和返回。用同一设备和内容对照开启与关闭时的帧时间、掉帧与发热。标明设备、系统、场景与回退情况，网页截图不能替代原生验收。
