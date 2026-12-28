import appPreset from '../../../resources/visual-design/liquid-app-preset.json';
import templatePreset from '../../../resources/visual-design/liquid-template-preset.json';
import optics from '../../../resources/visual-design/liquid-optics.json';
import type { StyleEffect } from './appearance';

export const LIQUID_PRESETS = { app: appPreset, web: templatePreset };

// A portable kit keeps the original entry points, plus a self-contained Expo
// module with the asset names Context.assets.open() actually looks up.
export const LIQUID_KIT_FILES = {
  'LIQUID-USAGE.md': 'liquid-usage.md',
  'liquid-material.agsl': 'liquid-material.agsl',
  'liquid-app-preset.json': 'liquid-app-preset.json',
  'liquid-template-preset.json': 'liquid-template-preset.json',
  'liquid-optics.json': 'liquid-optics.json',
  'liquid-android-reference.kt': 'liquid-android-reference.kt',
  'liquid-material-source.ts': 'liquid-material-source.txt',
  'liquid-webgl.ts': 'liquid-webgl-source.txt',
  'mint-lens/LICENSE': 'mint-lens/LICENSE',
  'mint-lens/expo-module.config.json': 'mint-lens/expo-module.config.json',
  'mint-lens/android/build.gradle': 'mint-lens/build.gradle',
  'mint-lens/android/src/main/AndroidManifest.xml': 'mint-lens/AndroidManifest.xml',
  'mint-lens/android/src/main/assets/em-liquid-app.json': 'liquid-app-preset.json',
  'mint-lens/android/src/main/assets/em-liquid-material.agsl': 'liquid-material.agsl',
  'mint-lens/android/src/main/java/em/lens/LensModule.kt': 'liquid-android-reference.kt',
  'mint-lens/LensBackdrop.tsx': 'mint-lens/LensBackdrop.tsx',
  'mint-lens/appearance-jelly.ts': 'mint-lens/appearance-jelly.ts',
  'mint-lens/LiquidSurface.tsx': 'mint-lens/LiquidSurface.tsx',
} as const;

const finishes = {
  subtle: { frostOpacity: 0 },
  standard: { frostOpacity: 0.5 },
  sharedOptics: true,
} as const;

export const MINTLENS_PROFILE = {
  reference: 'EasyMintMobile/modules/mint-lens',
  module: 'MintLens',
  source: 'mint-lens/android/src/main/java/em/lens/LensModule.kt',
  shader: 'mint-lens/android/src/main/assets/em-liquid-material.agsl',
  rawPreset: 'mint-lens/android/src/main/assets/em-liquid-app.json',
  binding: 'mint-lens/LensBackdrop.tsx',
  example: 'mint-lens/LiquidSurface.tsx',
  renderer: 'AGSL RuntimeShader',
  capture: 'RenderNode',
  minimumOpticalApi: 33,
  requiresHardwareAcceleration: true,
  resolvedOverrides: optics.sharedOptics,
  // makeShader expects the unmodified JSON. These numbers are resolved output.
  resolvedUse: 'For inspection or ports only. Never feed resolved overrides back into the input preset.',
  geometry: {
    samplePaddingDp: 26,
    bevelToHeight: appPreset.parameters.bevelRatio,
    widthToBevel: appPreset.parameters.width,
    sideWidth: appPreset.parameters.sideWidth,
    sharedRefractionWidth: 1.3,
    sharedDispersionWidth: 1.5,
    composerAndThumbInnerBend: 0.25,
  },
  roles: {
    composer: {
      composerOptics: true,
      composerContour: true,
      castShade: 'light',
      blurDp: appPreset.parameters.blur,
      radiusDp: 24,
    },
    button: {
      composerOptics: true,
      composerContour: false,
      castShade: false,
      blurDp: appPreset.parameters.blur,
      radius: 'height / 2',
    },
    selection: {
      selection: true,
      sharedOptics: true,
      blurDp: 0,
      capture: 'target RenderEffect at transformed thumb bounds',
    },
    bar: { composerOptics: false, radiusDp: 0, blurDp: 8, refraction: false },
  },
  fallback:
    'Platform blur or opaque fill when the native view, target, hardware acceleration or API level is unavailable.',
} as const;

export function nativeLiquidMaterial(effect: StyleEffect) {
  return {
    blur: appPreset.parameters.blur,
    liquidGlass: { ...appPreset.parameters, ...optics.sharedOptics },
    android: { ...MINTLENS_PROFILE, frostOpacity: finishes[effect].frostOpacity },
  };
}

export function liquidMaterialContract(effect: StyleEffect = 'subtle') {
  return {
    prepareSources: 'set_project_design(output: liquid-kit)',
    schemaVersion: 1,
    material: 'shared-droplet-v1',
    primaryWebBackend: 'webgl2',
    primaryReference: 'EasyMint Android / MintLens',
    preset: 'liquid-template-preset.json',
    appPreset: 'liquid-app-preset.json',
    kernel: 'liquid-material.agsl',
    webSource: 'liquid-webgl.ts',
    androidSource: 'liquid-android-reference.kt',
    guide: 'LIQUID-USAGE.md',
    platforms: {
      android: { status: 'implemented-reference', ...MINTLENS_PROFILE },
      web: {
        status: 'implemented',
        capture: 'controlled DOM texture cache',
        renderer: 'GLSL WebGL 2',
        role: 'HTML preview and web targets only',
        mobileHtmlIsNative: false,
        sampleBlurPx: templatePreset.parameters.blur,
      },
      ios: {
        status: 'native-system-integration',
        minimumSystemVersion: 26,
        renderer: 'expo-glass-effect GlassView',
        style: 'clear',
        fallback: 'BlurView',
        reducedTransparency: 'opaque',
        sharedShaderParity: false,
      },
      harmony: { status: 'requires-native-port', fallback: 'platform material or blur', sharedShaderParity: false },
    },
    finishes,
    selectedFrostOpacity: finishes[effect].frostOpacity,
    acceptance: [
      'real-background-sampling',
      'continuous-rim-refraction',
      'fine-lateral-dark-contours',
      'fine-horizontal-light-contours',
      'light-dark-themes',
      'foreground-input-preserved',
      'target-device-validation',
    ],
  };
}

/** Included even before any optional source files have been requested. */
export function liquidPortingGuide(effect: StyleEffect) {
  return `## Liquid Glass implementation

Use **EasyMint Android / MintLens** as the implementation reference for Android. For React Native, Compose or Flutter on Android, render the lens on a native view. The WebGL 2 player, showcase-mobile.html and export-mobile are browser previews. A WebView or DOM capture loop is unnecessary for a native app.

For the matching Android AGSL source, request set_project_design(output: liquid-kit). Read LIQUID-USAGE.md and start with mint-lens/android/src/main/java/em/lens/LensModule.kt, its two assets and mint-lens/LensBackdrop.tsx. The local Expo module is ready to copy into modules/mint-lens in an Expo app that does not already register MintLens. Rebuild the native app after integration.

On API 33+ with hardware acceleration, record a separate backdrop in a RenderNode, sample 26 dp beyond the bounds, then apply RenderEffect blur followed by RuntimeShader. Optics.makeShader applies the shared corrections to the raw app preset exactly once. Check native-tokens.json for resolved values and the composer, button, selection and bar roles. The moving thumb attaches a shader directly to its track. Keep its real transformed bounds and skip the blur pass. Keep input, accessible buttons and touches outside the sampled content. The selected frost layer opacity is ${finishes[effect].frostOpacity}. Both finishes share the same lens.

Use a declared blur or opaque fallback for unsupported devices. Measure scrolling, keyboard movement, dragging, frame times and thermal cost on the actual target. For web targets, use the bundled WebGL implementation and its fallback. Long DOM captures may stall. iOS and Harmony require their own native implementations. Preview pixels or frame rate on desktop cannot establish native parity.`;
}
