// Reader of the ground part of a terrain. The writer is
// crates/core/src/terrain/ground.rs, and docs/map-format.md ("Ground part")
// describes the layout. The part can come from a file of anyone, so every size
// is checked before it is used.

import type { GroundData, GroundPath, GroundPathKind } from './groundTypes.ts';
import { requireValue } from './checks.ts';
import {
  MAX_GROUND_BIOME_SIDE,
  MAX_GROUND_HEIGHT_SIDE,
  MAX_GROUND_NODES,
  MAX_GROUND_PATHS,
  MAX_GROUND_SPLAT_SIDE,
  MAX_GROUND_WATER_SIDE,
  MAX_WORLD_SIZE,
} from './limits.ts';

const MAGIC = 0x47504452, VERSION = 1;
const HEADER_BYTES = 56, PATH_BYTES = 12, NODE_BYTES = 12;
/** Path kinds by their stored code. */
const KINDS: readonly GroundPathKind[] = ['road', 'rail', 'river', 'powerline'];
/** Sum of the stored weights of a splat texel. */
const SPLAT_SUM = 15;
/** Two weights of a byte as two weights of 255, and the sum of the stored ones. */
const PAIR = Uint16Array.from({ length: 256 }, (_, byte) => (byte & 15) * 17 | (byte >> 4) * 17 << 8);
const PAIR_SUM = Uint8Array.from({ length: 256 }, (_, byte) => (byte & 15) + (byte >> 4));

/** Numbers of a square grid from their differences to what three neighbours
 * predict: all low bytes, then all high bytes. */
function unpackDifferences(packed: Uint8Array, side: number): Int16Array<ArrayBuffer> {
  const cells = side * side, out = new Int16Array(cells);
  let above = 0;
  for (let cell = 0; cell < side; cell++) {
    const stored = packed[cell]! | packed[cells + cell]! << 8;
    above += stored >>> 1 ^ -(stored & 1);
    out[cell] = above;
  }
  for (let cell = side; cell < cells;) {
    // The first cell of a row has only the one above it.
    let left = 0, corner = 0;
    for (const end = cell + side; cell < end; cell++) {
      const stored = packed[cell]! | packed[cells + cell]! << 8, up = out[cell - side]!;
      left = left + up - corner + (stored >>> 1 ^ -(stored & 1)) << 16 >> 16;
      corner = up;
      out[cell] = left;
    }
  }
  return out;
}

/** Splat weights as two RGBA images. Four planes hold two channels each. */
function unpackSplat(packed: Uint8Array, side: number): [Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>] {
  const cells = side * side, first = new Uint32Array(cells), second = new Uint32Array(cells);
  for (let cell = 0; cell < cells; cell++) {
    const a = packed[cell]!, b = packed[cells + cell]!, c = packed[2 * cells + cell]!, d = packed[3 * cells + cell]!;
    // The writer shares out all of the sum, so this holds for every good file.
    requireValue(PAIR_SUM[a]! + PAIR_SUM[b]! + PAIR_SUM[c]! + PAIR_SUM[d]! === SPLAT_SUM, 'The ground weights are damaged');
    first[cell] = PAIR[a]! | PAIR[b]! << 16;
    second[cell] = PAIR[c]! | PAIR[d]! << 16;
  }
  // Red is the low byte, as on every platform that runs the viewer.
  return [new Uint8Array(first.buffer), new Uint8Array(second.buffer)];
}

/** Biome weights as an RGBA image from four planes. */
function unpackBiome(packed: Uint8Array, side: number): Uint8Array<ArrayBuffer> {
  const cells = side * side, out = new Uint8Array(cells * 4);
  for (let cell = 0; cell < cells; cell++) {
    let sum = 0;
    for (let channel = 0; channel < 4; channel++) sum += out[cell * 4 + channel] = packed[channel * cells + cell]!;
    requireValue(sum <= 255, 'The biome weights are damaged');
  }
  return out;
}

function unpackPaths(view: DataView, at: number, paths: number, nodes: number): GroundPath[] {
  const points = new Float32Array(nodes * 3), start = at + paths * PATH_BYTES, out: GroundPath[] = [];
  for (let i = 0; i < points.length; i++) {
    points[i] = view.getFloat32(start + i * 4, true);
    requireValue(Number.isFinite(points[i]), 'A path node is not a number');
  }
  let used = 0;
  for (let i = 0; i < paths; i++, at += PATH_BYTES) {
    const kind = KINDS[view.getUint8(at)], loop = view.getUint8(at + 2), width = view.getFloat32(at + 4, true), count = view.getUint32(at + 8, true);
    requireValue(kind !== undefined && loop <= 1 && view.getUint8(at + 3) === 0 && Number.isFinite(width) && width >= 0 && count >= 2 && count <= nodes - used, 'A path is damaged');
    out.push({ kind, width, tier: view.getUint8(at + 1), loop: loop === 1, nodes: points.subarray(used * 3, (used + count) * 3) });
    used += count;
  }
  requireValue(used === nodes, 'The path nodes are damaged');
  return out;
}

/** Decode a ground part. */
export function unpackGround(bytes: Uint8Array): GroundData {
  requireValue(bytes.length >= HEADER_BYTES, 'The ground part is too short');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  requireValue(view.getUint32(0, true) === MAGIC, 'This is not a ground part');
  requireValue(view.getUint32(4, true) === VERSION, 'The ground part has an unknown version');
  const size = (at: number, least: number, most: number): number => {
    const value = view.getUint32(at, true);
    requireValue(value >= least && value <= most, 'The ground part has a size outside the limits');
    return value;
  };
  const worldSize = size(8, 1, MAX_WORLD_SIZE);
  const heightSide = size(12, 2, MAX_GROUND_HEIGHT_SIDE), splatSide = size(16, 1, MAX_GROUND_SPLAT_SIDE);
  const biomeSide = size(20, 1, MAX_GROUND_BIOME_SIDE), waterSide = size(24, 2, MAX_GROUND_WATER_SIDE);
  const pathCount = size(28, 0, MAX_GROUND_PATHS), nodes = size(32, 0, MAX_GROUND_NODES);
  const heightScale = view.getFloat64(40, true), heightOffset = view.getFloat64(48, true);
  requireValue(heightScale > 0 && heightScale < 1 && Math.abs(heightOffset) <= MAX_WORLD_SIZE, 'The ground part has an unknown height scale');
  let at = HEADER_BYTES;
  const take = (length: number): Uint8Array => bytes.subarray(at, at += length);
  const heights = take(2 * heightSide ** 2), splat = take(4 * splatSide ** 2), biome = take(4 * biomeSide ** 2), water = take(2 * waterSide ** 2);
  requireValue(bytes.length === at + pathCount * PATH_BYTES + nodes * NODE_BYTES, 'The ground part has a wrong length');
  const [splat0, splat1] = unpackSplat(splat, splatSide);
  return {
    worldSize, heightScale, heightOffset,
    heightSide, heights: unpackDifferences(heights, heightSide),
    splatSide, splat0, splat1,
    biomeSide, biome: unpackBiome(biome, biomeSide),
    waterSide, water: unpackDifferences(water, waterSide),
    paths: unpackPaths(view, at, pathCount, nodes),
  };
}

/** Memory of a ground part, to hand it over to the page without a copy. The
 * paths share one buffer. */
export function groundBuffers(ground: GroundData): ArrayBuffer[] {
  const { heights, splat0, splat1, biome, water, paths } = ground;
  const nodes = paths[0] ? [paths[0].nodes] : [];
  return [heights, splat0, splat1, biome, water, ...nodes].map(part => part.buffer as ArrayBuffer);
}
