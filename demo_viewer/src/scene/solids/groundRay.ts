import type { Hit } from './solidShape.ts';

interface Point { readonly x: number; readonly y: number; readonly z: number }
/** Height of the ground, or null where there is none. */
export type HeightAt = (x: number, z: number) => number | null;

/** A step is as long as half of the height above the ground, within these limits in metres. */
const SHORTEST = 1, LONGEST = 8;
/** Halvings of the last step. */
const HALVINGS = 9;
/** Metres between two heights that tell the slope. */
const SLOPE = 0.5;

/** Shorten `hit` to the place where a way along a unit vector goes into the ground. Who
 * starts below it is in a cave or a tunnel, where it does not count. */
export function castGround(heightAt: HeightAt, from: Point, way: Point, hit: Hit): void {
  const above = (distance: number): number => {
    const ground = heightAt(from.x + way.x * distance, from.z + way.z * distance);
    return ground === null ? Infinity : from.y + way.y * distance - ground;
  };
  let height = above(0), at = 0;
  if (height < 0) return;
  while (at < hit.distance) {
    let next = Math.min(hit.distance, at + Math.max(SHORTEST, Math.min(LONGEST, height / 2)));
    height = above(next);
    if (height >= 0) { at = next; continue; }
    for (let i = 0; i < HALVINGS; i++) {
      const middle = (at + next) / 2;
      if (above(middle) < 0) next = middle;
      else at = middle;
    }
    const x = from.x + way.x * at, z = from.z + way.z * at, ground = heightAt(x, z) ?? 0;
    hit.distance = at;
    hit.x = ground - (heightAt(x + SLOPE, z) ?? ground);
    hit.y = SLOPE;
    hit.z = ground - (heightAt(x, z + SLOPE) ?? ground);
    return;
  }
}
