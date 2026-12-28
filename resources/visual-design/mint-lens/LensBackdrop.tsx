import { useLayoutEffect, useState } from 'react';
import type { PropsWithChildren, RefObject } from 'react';
import { findNodeHandle, Platform, StyleSheet, type ViewInstance } from 'react-native';
import type { ViewProps } from 'react-native';
import { requireNativeViewManager, requireOptionalNativeModule } from 'expo-modules-core';

const Lens = Platform.OS === 'android' && Number(Platform.Version) >= 33 && requireOptionalNativeModule('MintLens')
  ? requireNativeViewManager<ViewProps & { radius: number; targetTag: number; freezeSampling?: boolean; selection?: boolean; composerOptics?: boolean; composerContour?: boolean; opticsTheme?: string }>('MintLens')
  : null;

export const hasNativeLens = Lens !== null;

const CastShade = hasNativeLens
  ? requireNativeViewManager<ViewProps & { radius: number; bottomOutset: number; topOutset: number }>('MintLens', 'CastShade')
  : null;

// Leave room for the same 8 dp falloff used below the appearance thumb.
// Absolute positioning keeps it out of the composer and keyboard layout.
const CAST_SHADE_BOTTOM_OUTSET = 8;
const CAST_SHADE_TOP_OUTSET = 1;
const CAST_SHADE_SIDE_OUTSET = 1;

export function ComposerCastShade({ radius }: { radius: number }) {
  return CastShade ? <CastShade pointerEvents="none" radius={radius} bottomOutset={CAST_SHADE_BOTTOM_OUTSET} topOutset={CAST_SHADE_TOP_OUTSET}
    style={[StyleSheet.absoluteFill, { top: -CAST_SHADE_TOP_OUTSET, bottom: -CAST_SHADE_BOTTOM_OUTSET, left: -CAST_SHADE_SIDE_OUTSET, right: -CAST_SHADE_SIDE_OUTSET }]} /> : null;
}

export function LensBackdrop({ radius, target, selection, composerOptics, composerContour, opticsTheme, freezeSampling, children }: PropsWithChildren<{ radius: number; selection?: boolean; composerOptics?: boolean; composerContour?: boolean; opticsTheme?: string; freezeSampling?: boolean; target?: RefObject<ViewInstance | null> }>) {
  const [targetTag, setTargetTag] = useState<number | null>(null);
  useLayoutEffect(() => {
    setTargetTag(target?.current ? findNodeHandle(target.current) ?? null : null);
  }, [target]);
  return Lens && targetTag !== null
    ? <Lens pointerEvents="none" radius={radius} selection={selection ?? false} composerOptics={composerOptics ?? false} composerContour={composerContour ?? false} opticsTheme={opticsTheme} freezeSampling={freezeSampling ?? false} targetTag={targetTag} style={StyleSheet.absoluteFill} />
    : <>{children}</>;
}
