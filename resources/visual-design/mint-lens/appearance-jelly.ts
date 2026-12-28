export const JELLY_OVERHANG = 13;

/** PanResponder supplies horizontal velocity in logical pixels per millisecond. */
export function jellyStrength(velocity: number): number {
  const t = Math.min(1, Math.max(0, (Math.abs(velocity) - 0.15) / 0.46));
  return t * t * (3 - 2 * t);
}

/** Let the compression survive the brief zero velocity at a change of direction. */
export function jellyTurnCarry(peak: number, elapsedMs: number): number {
  const t = Math.min(1, Math.max(0, (elapsedMs - 25) / 50));
  return peak * (1 - t * t * (3 - 2 * t));
}

export function jellyScale(width: number, height: number, trackHeight: number) {
  if (width <= 0 || height <= 0) return { x: 1, y: 1 };
  // Meet at the same diameter. On narrow layouts, don't grow the width just to reach it.
  const diameter = Math.min(width, trackHeight + JELLY_OVERHANG * 2);
  if (diameter < height) return { x: 1, y: 1 };
  return { x: diameter / width, y: diameter / height };
}

/** Integrate the shape independently of the thumb's finger-tracking position. */
export function advanceJelly(
  value: number,
  velocity: number,
  target: number,
  elapsedMs: number,
  dragging: boolean,
) {
  const stiffness = dragging ? 335 : 240;
  // Follow the gesture smoothly, then let the shape rebound a little more freely.
  const damping = dragging ? 33.5 : 10.2;
  let remaining = Math.min(40, Math.max(0, elapsedMs));
  while (remaining > 0) {
    const step = Math.min(remaining, 8);
    const dt = step / 1000;
    velocity += (stiffness * (target - value) - damping * velocity) * dt;
    value += velocity * dt;
    remaining -= step;
  }
  return { value, velocity };
}
