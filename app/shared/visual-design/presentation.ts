import { isMobileTarget } from '../project-targets';
import type { PreviewDevice, StylePreset } from './presets';

/** Starting composition, independent of project targets and the user's preview override. */
export const PRESENTATION = {
  minimalism: 'web',
  flat: 'web',
  material: 'app',
  glass: 'desktop',
  neumorphism: 'software',
  skeuomorphism: 'desktop',
  'liquid-glass': 'app',
  claymorphism: 'app',
  business: 'software',
  luxury: 'web',
  bento: 'desktop',
  colorful: 'app',
  retro: 'web',
  soft: 'app',
  editorial: 'web',
  dark: 'software',
  tech: 'software',
  porcelain: 'responsive',
} as const satisfies Record<StylePreset['id'], 'web' | 'desktop' | 'software' | 'app' | 'responsive'>;

export function previewDevice(
  style: string,
  targets: readonly string[] = [],
  fallback: PreviewDevice = 'web',
): PreviewDevice {
  const mobile = targets.some((t) => isMobileTarget(t) || t === 'wechat-miniprogram');
  const desktop = targets.some((t) => t.endsWith('-desktop'));
  if (mobile !== desktop) return mobile ? 'mobile' : 'web';
  if (!Object.hasOwn(PRESENTATION, style)) return fallback;
  const kind = PRESENTATION[style as keyof typeof PRESENTATION];
  return kind === 'app' ? 'mobile' : kind === 'responsive' ? fallback : 'web';
}
