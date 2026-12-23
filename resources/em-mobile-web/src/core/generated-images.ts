import { createContext, useContext, useEffect, useState } from 'react';
import type { TurnView } from './turns';

export const GenerationSource = createContext<null | ((id: string) => Promise<string[]>)>(null);

export function imageCalls(turn: TurnView) {
  const calls = new Map<string, boolean>();
  for (const piece of turn.pieces)
    if (piece.kind === 'process') {
      for (const item of piece.items) {
        if (item.kind !== 'tool' || item.tool.name !== 'generate_image') continue;
        if (item.tool.imagePath) calls.set(item.tool.id, true);
        else if (turn.active && item.tool.state !== 'error' && !calls.has(item.tool.id)) calls.set(item.tool.id, false);
      }
    }
  return [...calls];
}

export function useGeneratedImages(id: string, finished: boolean) {
  const load = useContext(GenerationSource);
  const [result, setResult] = useState<{ load: typeof load; images: string[] }>();
  useEffect(() => {
    if (!load || !finished) return;
    let active = true;
    void load(id)
      .then((images) => {
        if (active) setResult({ load, images: images.filter((uri) => /^data:image\/webp;base64,/.test(uri)) });
      })
      .catch(() => {
        if (active) setResult({ load, images: [] });
      });
    return () => {
      active = false;
    };
  }, [id, finished, load]);
  return finished && result?.load === load ? result?.images : undefined;
}
