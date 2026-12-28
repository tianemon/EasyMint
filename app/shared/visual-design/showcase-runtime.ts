import { mountPorcelain } from './porcelain';
import { mountSceneJourneys } from './scene-journeys';
import { mountShowcase } from './showcase-interactions';
import { mountRelayDesk } from './cyberpunk-scene';
import { mountCyberpunkMotion } from './cyberpunk-motion';
import { CYBERPUNK_LAND } from './cyberpunk-land';
import { mountLiquidShowcase } from './liquid-interactions';
import { mountLiquidWebGL } from './liquid-webgl';
import { LIQUID_WEBGL_RUNTIME } from './liquid-webgl-runtime-source';
import { sceneIcon, SCENE_ICON_LICENSE } from './scene-icons';

export function mountShowcasePreview(root: HTMLElement, english: boolean): () => void {
  if (root.dataset.style === 'porcelain') return mountPorcelain(root, english);
  if (root.hasAttribute('data-ios-root')) return mountLiquidShowcase(root, english, sceneIcon, mountLiquidWebGL);
  if (root.dataset.style === 'tech') {
    const desk = mountRelayDesk(root, english);
    const motion = mountCyberpunkMotion(root, english, CYBERPUNK_LAND);
    return () => {
      motion();
      desk();
    };
  }
  const journeys = mountSceneJourneys(root, english, sceneIcon),
    dispose = mountShowcase(root, english);
  return () => {
    journeys();
    dispose();
  };
}
/** Export the same implementations, with explicit dependencies and no bundler-scope references. */
export function showcaseRuntimeSource(): string {
  return `/* EasyMint scene runtime */\n/* Lucide icon license\n${SCENE_ICON_LICENSE}*/\n/* geographic data: Natural Earth (public domain), world-atlas (ISC). Copyright 2013-2019 Michael Bostock. Permission to use, copy, modify, and/or distribute this software for any purpose with or without fee is hereby granted, provided that the above copyright notice and this permission notice appear in all copies. THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE. */\n${LIQUID_WEBGL_RUNTIME}\n(() => { const scene = document.querySelector('.sc-page'); if (!scene) return; const english = document.documentElement.lang === 'en'; const sceneIcon=${sceneIcon.toString()}; if (scene.dataset.device !== 'mobile') {
  const resize=()=>{const compact=innerHeight<500 && scene.clientWidth>600;scene.dataset.sceneCompact=String(compact);scene.dataset.gxCompact=String(innerHeight<500 && scene.clientWidth>670)};
  resize(); window.addEventListener('resize',resize);
}
if(scene.dataset.style==='tech') { (${mountRelayDesk.toString()})(scene,english); (${mountCyberpunkMotion.toString()})(scene, english, ${JSON.stringify(CYBERPUNK_LAND)}); } else if (scene.dataset.style==='porcelain') { (${mountPorcelain.toString()})(scene,english); } else if (scene.hasAttribute('data-ios-root')) { (${mountLiquidShowcase.toString()})(scene, english, sceneIcon, EmLiquidWebGL.mountLiquidWebGL); } else { (${mountSceneJourneys.toString()})(scene,english,sceneIcon); (${mountShowcase.toString()})(scene, english);  } })();`;
}

/** The packaged JS can already contain a generated scene bundle. Mount exactly once. */
export function withShowcaseRuntime(runtime: string): string {
  const marker = '/* EasyMint scene runtime */';
  const at = runtime.indexOf(marker);
  return (at < 0 ? runtime + '\n' : runtime.slice(0, at)) + showcaseRuntimeSource();
}
