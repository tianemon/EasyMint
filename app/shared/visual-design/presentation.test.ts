import { availableStyleEffects, defaultStyleEffect } from './appearance';
import { describe, expect, it } from 'vitest';
import { createVisualSpec, visualSpecPrompt, previewVisualVariables } from './spec';
import { createSceneContract } from './scene-contract';
import { PRESENTATION, previewDevice } from './presentation';
import { STYLE_PRESETS } from './presets';

describe('the initial layout belongs to the style, not the project platform', () => {
  it('makes every preset available, leaving the porcelain widget responsive', () => {
    expect(Object.keys(PRESENTATION).sort()).toEqual(STYLE_PRESETS.map((item) => item.id).sort());
    expect(previewDevice('porcelain', [], 'mobile')).toBe('mobile');
    expect(previewDevice('porcelain')).toBe('web');
    expect(previewDevice('custom', [], 'mobile')).toBe('mobile');
    expect(previewDevice('constructor')).toBe('web');
  });
  it('uses a phone for touch-led examples and a wide preview for the publication, desktop and software examples', () => {
    const phone = STYLE_PRESETS.filter((item) => previewDevice(item.id, ['web']) === 'mobile').map((item) => item.id);
    expect(phone.sort()).toEqual(['claymorphism', 'colorful', 'liquid-glass', 'material', 'soft']);
    expect(previewDevice('tech', ['web'], 'mobile')).toBe('web');
    expect(previewDevice('glass')).toBe('web');
    expect(previewDevice('editorial')).toBe('web');
  });
  it('respects explicit platform families, using the preferred presentation for mixed targets', () => {
    for (const device of ['ios-mobile', 'harmony-mobile', 'android-mobile', 'wechat-miniprogram']) {
      expect(previewDevice('tech', [device])).toBe('mobile');
      expect(previewDevice('tech', ['web', device])).toBe('mobile');
    }
    for (const device of ['windows-desktop', 'macos-desktop', 'linux-desktop']) {
      expect(previewDevice('liquid-glass', [device])).toBe('web');
      expect(previewDevice('liquid-glass', [device, 'ios-mobile'])).toBe('mobile');
      expect(previewDevice('tech', [device, 'android-mobile'])).toBe('web');
    }
  });
  it('keeps photography local to the relevant scenes and out of generated project instructions', () => {
    for (const { id } of STYLE_PRESETS) {
      const spec = createVisualSpec({ styleId: id });
      const sheet = previewVisualVariables(spec, 'file:///EasyMint/app/renderer/dist/index.html')['--scene-photo'];
      if (id === 'editorial') expect(sheet).toBe('url("file:///EasyMint/app/renderer/dist/visual-photos/architecture.webp")');
      else if (id === 'luxury') expect(sheet).toBe('url("file:///EasyMint/app/renderer/dist/visual-photos/atelier.webp")');
      else expect(sheet).toBeUndefined();
      expect(JSON.stringify(spec)).not.toContain('data:image/');
      expect(visualSpecPrompt(spec)).not.toContain('data:image/');
    }
  });
  it('exports the example context without limiting the chosen platform or an arbitrary brief', () => {
    const spec = createVisualSpec({ styleId: 'tech', targets: ['android-mobile'] });
    expect(createSceneContract(spec)).toMatchObject({
      presentation: 'software',
      sources: { web: 'showcase.html', mobile: 'showcase-mobile.html' },
    });
    expect(spec.selection.targets).toEqual(['android-mobile']);
    expect(
      createSceneContract(createVisualSpec({ styleId: 'custom', brief: 'Photographic travel journal' })),
    ).not.toHaveProperty('presentation');
  });
});

describe('distinct presentations in the style picker', () => {
  it('uses one control group only when there are two meaningful options', () => {
    const singles = ['flat', 'minimalism', 'material', 'colorful', 'soft', 'porcelain'];
    for (const { id } of STYLE_PRESETS) {
      const effects = availableStyleEffects(id);
      expect(effects[0]).toBe(defaultStyleEffect(id));
      expect(effects.length).toBe(singles.includes(id) ? 1 : 2);
      const variants = effects.map((effect) => createSceneContract(createVisualSpec({ styleId: id, effect })));
      if (variants.length === 2) {
        expect(variants[0]).toHaveProperty('variant', expect.any(String));
        expect(variants[1]).toHaveProperty('variant', expect.any(String));
        const [first, second] = variants.map((v) => ('variant' in v ? v.variant : undefined));
        expect(first).not.toEqual(second);
      }
    }
  });
  it('preserves explicit legacy choices while the picker offers a single default', () => {
    expect(availableStyleEffects('custom')).toEqual(['standard']);
    expect(availableStyleEffects('minimalism')).toEqual(['standard']);
    expect(createVisualSpec({ styleId: 'minimalism', effect: 'subtle' }).selection.effect).toBe('subtle');
    expect(availableStyleEffects('liquid-glass')).toEqual(['subtle', 'standard']);
  });
});
