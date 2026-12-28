// Small Android integration example for a consuming app. The underlying
// LensBackdrop, lens views and shader are supplied alongside this component.
import type { PropsWithChildren, RefObject } from 'react';
import { Animated, StyleSheet, View, type ViewInstance, type ViewStyle, type StyleProp } from 'react-native';
import { BlurView } from 'expo-blur';
import { ComposerCastShade, hasNativeLens, LensBackdrop } from './LensBackdrop';

type SurfaceProps = PropsWithChildren<{
  target: RefObject<ViewInstance | null>;
  role: 'composer' | 'button' | 'bar';
  theme: 'light' | 'dark';
  /** Composer uses 24 dp. For a circular button supply half of its measured diameter. */
  radius: number;
  /** Theme tokens supplied by the host. The fallback must support readable ink on its own. */
  frostColor: string;
  fallbackColor: string;
  finish?: 'clear' | 'frosted';
  freezeSampling?: boolean;
  /** Set false for software drawing or a device on which the measured cost is too high. */
  allowLens?: boolean;
  reduceTransparency?: boolean;
  style?: StyleProp<ViewStyle>;
}>;

export function LiquidSurface({
  target,
  theme,
  role,
  radius,
  frostColor,
  fallbackColor,
  finish = 'clear',
  allowLens = true,
  freezeSampling = false,
  reduceTransparency = false,
  style,
  children,
}: SurfaceProps) {
  const bar = role === 'bar';
  const r = bar ? 0 : radius;
  const composer = role === 'composer';
  const native = hasNativeLens && allowLens && !reduceTransparency;
  const fallback = reduceTransparency ? (
    <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: fallbackColor }]} />
  ) : (
    <BlurView
      pointerEvents="none"
      style={StyleSheet.absoluteFill}
      tint={theme}
      intensity={bar ? 42 : 8}
      blurTarget={target}
      blurMethod="dimezisBlurViewSdk31Plus"
    />
  );

  return (
    <View style={style}>
      <View pointerEvents="none" style={[StyleSheet.absoluteFill, { borderRadius: r, overflow: 'hidden' }]}>
        {native ? (
          <LensBackdrop
            target={target}
            radius={r}
            composerOptics={!bar}
            composerContour={composer}
            opticsTheme={theme}
            freezeSampling={freezeSampling}
          >
            {fallback}
          </LensBackdrop>
        ) : (
          fallback
        )}
        {/* Keep the same native lens in both finishes. Only the film opacity changes. */}
        {!reduceTransparency && !bar && (
          <View
            style={[StyleSheet.absoluteFill, { backgroundColor: frostColor, opacity: finish === 'frosted' ? 0.5 : 0 }]}
          />
        )}
      </View>
      {composer && native && theme === 'light' && <ComposerCastShade radius={r} />}
      {children}
    </View>
  );
}

type ThumbProps = Pick<SurfaceProps, 'target' | 'theme' | 'allowLens' | 'reduceTransparency' | 'fallbackColor'> & {
  height: number;
  style: React.ComponentProps<typeof Animated.View>['style'];
};

/** Mount next to the track, outside its children. The track owns the touch targets. */
export function LiquidThumb({
  target,
  theme,
  height,
  style,
  fallbackColor,
  allowLens = true,
  reduceTransparency,
}: ThumbProps) {
  const radius = height / 2;
  const fallback = <View style={[StyleSheet.absoluteFill, { backgroundColor: fallbackColor, borderRadius: radius }]} />;
  return (
    <Animated.View collapsable={false} pointerEvents="none" style={style}>
      {allowLens && hasNativeLens && !reduceTransparency ? (
        <LensBackdrop target={target} radius={radius} selection opticsTheme={theme}>
          {fallback}
        </LensBackdrop>
      ) : (
        fallback
      )}
    </Animated.View>
  );
}
