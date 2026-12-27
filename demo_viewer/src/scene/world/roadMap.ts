import * as THREE from 'three';
import type { GroundData, GroundPath } from '../../replay/groundTypes.ts';

// Roads are painted by the ground's own shader, so nothing lies on top of the ground
// that could flicker. A small map says which pieces of road are near a place, and the
// shader works out the exact distance to them.

/** Texels along one side of the map. */
const SIDE = 1024;
/** Nodes per row of the node texture. */
export const ROAD_NODES_WIDTH = 1024;
const MAX_NODES = 65_000;
/** Longest piece of a road in metres. */
const PIECE = 6;
/** Metres beside the edge that still count, for soft edges. */
const MARGIN = 1.5;

export interface RoadMap {
  /** Numbers of the two nearest pieces of different roads. Zero is none. */
  readonly pieces: Uint16Array<ArrayBuffer>;
  /** Native x and z, metres from the start, and half of the width, which is zero at the
   * end of a road and negative for rails. */
  readonly nodes: Float32Array<ArrayBuffer>;
  readonly rows: number;
}

/** Points along a path, close enough together to look round. */
function smooth({ nodes, loop }: GroundPath): [number, number][] {
  const count = nodes.length / 3;
  const at = (index: number, axis: 0 | 2): number => {
    const wrapped = loop ? (index + count) % count : Math.min(Math.max(index, 0), count - 1);
    return nodes[wrapped * 3 + axis]!;
  };
  const points: [number, number][] = [];
  const pieces = loop ? count : count - 1;
  for (let index = 0; index < pieces; index++) {
    const steps = Math.max(1, Math.ceil(Math.hypot(at(index + 1, 0) - at(index, 0), at(index + 1, 2) - at(index, 2)) / PIECE));
    for (let step = 0; step < steps; step++) {
      const t = step / steps;
      const curve = (axis: 0 | 2): number => {
        const [a, b, c, d] = [at(index - 1, axis), at(index, axis), at(index + 1, axis), at(index + 2, axis)];
        return b + 0.5 * t * (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (3 * (b - c) + d - a)));
      };
      points.push([curve(0), curve(2)]);
    }
  }
  if (count) points.push([at(loop ? 0 : count - 1, 0), at(loop ? 0 : count - 1, 2)]);
  return points;
}

/** Work out the map of all roads and rails. */
export function roadMap({ paths, worldSize }: Pick<GroundData, 'paths' | 'worldSize'>, side = SIDE): RoadMap {
  const values: number[] = [0, 0, 0, 0];
  const pieces = new Uint16Array(side * side * 2);
  const nearest = new Float32Array(side * side * 2).fill(Infinity);
  const owner = new Int32Array(side * side).fill(-1);
  const texel = worldSize / side, half = worldSize / 2;
  paths.forEach((path, road) => {
    if (path.kind !== 'road' && path.kind !== 'rail') return;
    const points = smooth(path);
    if (points.length < 2 || values.length / 4 + points.length > MAX_NODES) return;
    const width = path.width / 2;
    const reach = (width + MARGIN + texel * Math.SQRT1_2) / width;
    let along = 0;
    points.forEach(([x, z], index) => {
      const number = values.length / 4;
      const next = points[index + 1];
      values.push(x, z, along, next ? width * (path.kind === 'rail' ? -1 : 1) : 0);
      if (!next) return;
      const dx = next[0] - x, dz = next[1] - z, length = Math.hypot(dx, dz);
      along += length;
      const far = width * reach;
      const cell = (value: number): number => Math.min(side - 1, Math.max(0, Math.floor((value + half) / texel)));
      const [left, right] = [cell(Math.min(x, next[0]) - far), cell(Math.max(x, next[0]) + far)];
      const [top, bottom] = [cell(Math.min(z, next[1]) - far), cell(Math.max(z, next[1]) + far)];
      for (let row = top; row <= bottom; row++) {
        for (let column = left; column <= right; column++) {
          const px = (column + 0.5) * texel - half - x, pz = (row + 0.5) * texel - half - z;
          const t = Math.min(1, Math.max(0, (px * dx + pz * dz) / Math.max(length * length, 1e-9)));
          const distance = Math.hypot(px - dx * t, pz - dz * t) / width;
          if (distance > reach) continue;
          const texelAt = row * side + column, first = texelAt * 2;
          if (owner[texelAt] === road) {
            if (distance < nearest[first]!) { nearest[first] = distance; pieces[first] = number; }
          } else if (distance < nearest[first]!) {
            nearest[first + 1] = nearest[first]!; pieces[first + 1] = pieces[first]!;
            nearest[first] = distance; pieces[first] = number; owner[texelAt] = road;
          } else if (distance < nearest[first + 1]!) { nearest[first + 1] = distance; pieces[first + 1] = number; }
        }
      }
    });
  });
  const rows = Math.max(1, Math.ceil(values.length / 4 / ROAD_NODES_WIDTH));
  const nodes = new Float32Array(rows * ROAD_NODES_WIDTH * 4);
  nodes.set(values);
  return { pieces, nodes, rows };
}

/** The textures of a road map. */
export function roadTextures(ground: Pick<GroundData, 'paths' | 'worldSize'>): { pieces: THREE.DataTexture; nodes: THREE.DataTexture } {
  const map = roadMap(ground);
  const pieces = new THREE.DataTexture(map.pieces, SIDE, SIDE, THREE.RGIntegerFormat, THREE.UnsignedShortType);
  pieces.internalFormat = 'RG16UI';
  const nodes = new THREE.DataTexture(map.nodes, ROAD_NODES_WIDTH, map.rows, THREE.RGBAFormat, THREE.FloatType);
  for (const texture of [pieces, nodes]) texture.needsUpdate = true;
  return { pieces, nodes };
}
