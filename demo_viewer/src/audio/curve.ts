import type { Curve, SourceShape } from './types.ts';

/** Value of a curve of the game: cubic pieces with a slope at each end. A piece
 * without a slope is a step. */
export function curveAt(keys: Curve, at: number): number {
  const last = keys.length - 1;
  if (last < 0) return 1;
  if (at <= keys[0][0]) return keys[0][1];
  if (at >= keys[last][0]) return keys[last][1];
  let next = 1;
  while (keys[next][0] < at) next++;
  const from = keys[next - 1], to = keys[next];
  const length = to[0] - from[0];
  if (from[3] === null || to[2] === null) return from[1];
  const leave = from[3] * length, arrive = to[2] * length;
  const t = (at - from[0]) / length, t2 = t * t, t3 = t2 * t;
  return from[1] * (2 * t3 - 3 * t2 + 1) + leave * (t3 - 2 * t2 + t) + to[1] * (3 * t2 - 2 * t3) + arrive * (t3 - t2);
}

/** Share of the level that is left at a distance in metres. */
export function levelAt(shape: SourceShape, distance: number): number {
  if (shape.rolloff) return Math.max(0, curveAt(shape.rolloff, distance / shape.max));
  // Without a curve the engine halves the level with each doubling of the distance.
  return shape.min / Math.max(shape.min, Math.min(distance, shape.max));
}

/** The game turns a volume into a level with this power: half the volume then sounds
 * half as loud (`Sound.volumeExponent`, log2 of the root of 10). */
export const VOLUME_POWER = Math.log2(Math.sqrt(10));

export const volumeLevel = (volume: number): number => Math.max(0, volume) ** VOLUME_POWER;

export const decibels = (value: number): number => 10 ** (value / 20);
