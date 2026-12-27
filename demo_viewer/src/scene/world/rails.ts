import type { GroundPath } from '../../replay/groundTypes.ts';
import type { DecorPlacement, Vec3 } from '../../replay/types.ts';

// The game lays its rail lines out of tiles, one after the other along the path.

/** `assets/content/structures/train_tracks/train_track_3x18.prefab` and its half,
 * `train_track_3x9.prefab`. Both reach from their origin along the negative z axis. */
const LONG_TILE = 3750913262, SHORT_TILE = 1961961876;
/** Metres of the short tile. */
const SHORT = 9;
/** Cosine of the largest turn in the middle of a long tile. A tighter bend takes two
 * short ones. */
const STRAIGHT = Math.cos(4 * Math.PI / 180);

/** Points at equal steps along the nodes of a path, both ends included. */
function pointsAlong(nodes: Float32Array, step: number): Vec3[] {
  const node = (index: number): Vec3 => [nodes[index * 3], nodes[index * 3 + 1], nodes[index * 3 + 2]];
  const count = Math.floor(nodes.length / 3);
  const lengths: number[] = [];
  let total = 0;
  for (let index = 1; index < count; index++) {
    const [a, b] = [node(index - 1), node(index)];
    const length = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    lengths.push(length);
    total += length;
  }
  const steps = Math.round(total / step);
  if (steps === 0) return [];
  const points: Vec3[] = [];
  let segment = 0;
  let before = 0;
  for (let index = 0; index <= steps; index++) {
    const at = total * index / steps;
    while (segment < lengths.length - 1 && before + lengths[segment] < at) before += lengths[segment++];
    const share = lengths[segment] > 0 ? Math.min(1, (at - before) / lengths[segment]) : 0;
    const [a, b] = [node(segment), node(segment + 1)];
    points.push([a[0] + (b[0] - a[0]) * share, a[1] + (b[1] - a[1]) * share, a[2] + (b[2] - a[2]) * share]);
  }
  return points;
}

/** One tile from `start` to `end`, stretched a little so that neighbours touch. */
function tile(start: Vec3, end: Vec3, prefabId: number, tileLength: number): DecorPlacement {
  const degrees = 180 / Math.PI;
  const [x, y, z] = [end[0] - start[0], end[1] - start[1], end[2] - start[2]];
  const length = Math.max(Math.hypot(x, y, z), 1e-6);
  // The negative z axis of the tile points from its start to its end.
  return {
    prefabId,
    position: start,
    rotation: [Math.asin(y / length) * degrees, Math.atan2(-x, -z) * degrees, 0],
    scale: [1, 1, length / tileLength],
  };
}

/** True when the path hardly turns at `b`. */
function isStraight(a: Vec3, b: Vec3, c: Vec3): boolean {
  const [x, y, z] = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const [u, v, w] = [c[0] - b[0], c[1] - b[1], c[2] - b[2]];
  return x * u + y * v + z * w >= STRAIGHT * Math.hypot(x, y, z) * Math.hypot(u, v, w);
}

/** The track tiles of every rail line. */
export function railPlacements(paths: readonly GroundPath[]): DecorPlacement[] {
  const tiles: DecorPlacement[] = [];
  for (const { kind, nodes } of paths) {
    if (kind !== 'rail') continue;
    const points = pointsAlong(nodes, SHORT);
    for (let index = 0; index + 1 < points.length;) {
      const [a, b, c] = points.slice(index, index + 3) as [Vec3, Vec3, Vec3 | undefined];
      const long = c !== undefined && isStraight(a, b, c);
      tiles.push(long ? tile(a, c, LONG_TILE, 2 * SHORT) : tile(a, b, SHORT_TILE, SHORT));
      index += long ? 2 : 1;
    }
  }
  return tiles;
}
