import * as THREE from 'three';

// A dressed player consists of up to twenty meshes with a material each, and every one of
// them costs a draw call. From some distance nobody sees the difference when their colours
// lie in the tiles of one picture and their shapes in one geometry. Here are the shapes;
// `painter.ts` paints the picture, and `crowd.ts` draws many players at once.

/** One mesh of a player. */
export interface Shape {
  readonly geometry: THREE.BufferGeometry;
  readonly material: THREE.Material;
  /** Rigid shapes come with their bone and their place in the rest pose. */
  readonly bone?: number;
  readonly place?: THREE.Matrix4;
  /** A rigid shape with many triangles may get simpler. */
  readonly rough?: boolean;
}

/** Where the picture of a shape lies in a larger one: corner and size as shares of it. */
export interface Tile { readonly x: number; readonly y: number; readonly size: number }

/** Share of a tile that stays free around the picture, against the neighbours. */
export const RIM = 0.02;
/** Rough shapes with more triangles than this get simpler. */
const RIGID_TRIANGLES = 1200;
/** Corners within a cube of this size, in metres, become one: in rough shapes, and in the
 * coarse triangles for tiny players and most shadows. */
const CELL = 0.022, COARSE_CELL = 0.036;
/** Cubes on each axis. No thing of a player is larger. */
const STEPS = 4096;
/** Copies of a texture next to each other that a tile can hold. */
const MAX_COPIES = 3;

const _point = new THREE.Vector3();
const _normal = new THREE.Vector3();
const _turn = new THREE.Matrix3();

/** Work that can pause at each step. */
export type Work<T> = Generator<undefined, T>;
/** Corners between two steps. */
const STRIDE = 1200;

export function finish<T>(work: Work<T>): T {
  for (;;) {
    const { done, value } = work.next();
    if (done) return value;
  }
}

/** The triangles of a shape after its corners have moved together. */
export const simplify = (geometry: THREE.BufferGeometry, cell: number): number[] => finish(simplifying(geometry, cell));

/** The corners that a geometry draws. The levels of a model share one list of them. */
function drawn({ index, drawRange, attributes: { position } }: THREE.BufferGeometry): [first: number, end: number] {
  const { count } = index ?? position;
  return [Math.min(drawRange.start, count), Math.min(drawRange.start + drawRange.count, count)];
}

function* simplifying(geometry: THREE.BufferGeometry, cell: number): Work<number[]> {
  const { attributes: { position, normal }, index: list } = geometry, [begin, end] = drawn(geometry);
  const known = new Map<number, number>();
  const step = (value: number): number => Math.min(Math.max(Math.round(value / cell) + STEPS / 2, 0), STEPS - 1);
  /** Most corners belong to several triangles, so each vertex is looked at once. */
  const kept = new Int32Array(position.count).fill(-1);
  const corner = (i: number): number => {
    const vertex = list ? list.getX(i) : i;
    if (kept[vertex] >= 0) return kept[vertex];
    // Both sides of a thin plate must stay apart.
    const side = normal ? (normal.getX(vertex) > 0 ? 1 : 0) + (normal.getY(vertex) > 0 ? 2 : 0) + (normal.getZ(vertex) > 0 ? 4 : 0) : 0;
    const key = ((step(position.getX(vertex)) * STEPS + step(position.getY(vertex))) * STEPS + step(position.getZ(vertex))) * 8 + side;
    let first = known.get(key);
    if (first === undefined) known.set(key, first = vertex);
    kept[vertex] = first;
    return first;
  };
  const out: number[] = [];
  for (let i = begin; i + 2 < end; i += 3) {
    if ((i - begin) % STRIDE === 0) yield;
    const a = corner(i), b = corner(i + 1), c = corner(i + 2);
    if (a !== b && b !== c && a !== c) out.push(a, b, c);
  }
  return out;
}

/** The square of the texture coordinates that a shape uses. */
export interface Crop { readonly left: number; readonly top: number; readonly span: number }

/** A geometry made ready to become a part of another one. */
export interface Piece {
  readonly position: Float32Array;
  readonly normal: Float32Array;
  /** Place in the tile, from 0 to 1. */
  readonly uv: Float32Array;
  readonly color: Uint8Array;
  /** Null for a rigid shape. */
  readonly bones: Uint8Array | null;
  readonly weights: Uint8Array | null;
  readonly index: Uint32Array;
  /** Fewer triangles between the same vertices. */
  readonly coarse: Uint32Array;
  readonly crop: Crop;
  /** Square metres. */
  readonly area: number;
}
/** Many players wear the same clothes. A piece lives as long as its geometry. */
const pieces = new WeakMap<THREE.BufferGeometry, Map<string, { readonly work: Work<Piece>; done?: Piece }>>();

/** The piece of a shape. It is worked out once, step by step. */
export function* pieceOf({ geometry, material, bone, rough = false }: Shape): Work<Piece> {
  const painted = geometry.attributes.color !== undefined && material.vertexColors, rigid = bone !== undefined;
  const key = `${painted}/${rigid}/${rough}`;
  let own = pieces.get(geometry);
  if (!own) pieces.set(geometry, own = new Map());
  let piece = own.get(key);
  if (!piece) own.set(key, piece = { work: cut(geometry, painted, rigid, rough) });
  // Two players can wait for the same piece.
  while (!piece.done) {
    const { done, value } = piece.work.next();
    if (done) piece.done = value; else yield;
  }
  return piece.done;
}

function* cut(geometry: THREE.BufferGeometry, painted: boolean, rigid: boolean, rough: boolean): Work<Piece> {
  const { position: from, normal, uv, color, skinIndex, skinWeight } = geometry.attributes;
  const [begin, end] = drawn(geometry);
  const list = rough && (end - begin) / 3 > RIGID_TRIANGLES
    ? yield* simplifying(geometry, CELL)
    : Array.from({ length: end - begin }, (_, i) => geometry.index ? geometry.index.getX(begin + i) : begin + i);
  const known = new Int32Array(from.count).fill(-1), used: number[] = [];
  const index = Uint32Array.from(list, vertex => {
    if (known[vertex] < 0) known[vertex] = used.push(vertex) - 1;
    return known[vertex];
  });
  yield;
  const count = used.length, crop = cropOf(uv, used), { left, top, span } = crop, inner = 1 - 2 * RIM;
  const piece = {
    position: new Float32Array(count * 3), normal: new Float32Array(count * 3), uv: new Float32Array(count * 2), color: new Uint8Array(count * 3).fill(255),
    bones: rigid ? null : new Uint8Array(count * 4), weights: rigid ? null : new Uint8Array(count * 4), index,
  };
  for (const [i, vertex] of used.entries()) {
    if (i % STRIDE === 0) yield;
    _point.fromBufferAttribute(from, vertex).toArray(piece.position, i * 3);
    if (normal) _normal.fromBufferAttribute(normal, vertex); else _normal.set(0, 1, 0);
    _normal.normalize().toArray(piece.normal, i * 3);
    let u = uv ? (uv.getX(vertex) - left) / span : 0.5, v = uv ? (uv.getY(vertex) - top) / span : 0.5;
    // Too many copies for the tile: it holds one.
    if (u > 1.001 || u < -0.001) u -= Math.floor(u);
    if (v > 1.001 || v < -0.001) v -= Math.floor(v);
    piece.uv[i * 2] = RIM + Math.min(Math.max(u, 0), 1) * inner;
    piece.uv[i * 2 + 1] = RIM + Math.min(Math.max(v, 0), 1) * inner;
    if (painted) for (let k = 0; k < 3; k++) piece.color[i * 3 + k] = color.getComponent(vertex, k) * 255;
    for (let k = 0; k < 4; k++) {
      if (piece.bones) piece.bones[i * 4 + k] = skinIndex.array[vertex * 4 + k];
      if (piece.weights) piece.weights[i * 4 + k] = skinWeight.array[vertex * 4 + k];
    }
  }
  yield;
  const small = new THREE.BufferGeometry();
  small.setAttribute('position', new THREE.BufferAttribute(piece.position, 3));
  small.setAttribute('normal', new THREE.BufferAttribute(piece.normal, 3));
  small.setIndex(new THREE.BufferAttribute(index, 1));
  const coarse = Uint32Array.from(yield* simplifying(small, COARSE_CELL));
  return { ...piece, coarse, crop, area: areaOf(piece.position, index) };
}

function areaOf(position: Float32Array, index: Uint32Array): number {
  let area = 0;
  for (let i = 0; i + 2 < index.length; i += 3) {
    const a = index[i] * 3, b = index[i + 1] * 3, c = index[i + 2] * 3;
    const ux = position[b] - position[a], uy = position[b + 1] - position[a + 1], uz = position[b + 2] - position[a + 2];
    const vx = position[c] - position[a], vy = position[c + 1] - position[a + 1], vz = position[c + 2] - position[a + 2];
    const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx;
    area += Math.sqrt(x * x + y * y + z * z) / 2;
  }
  return area;
}

function cropOf(uv: THREE.BufferAttribute | THREE.InterleavedBufferAttribute | undefined, used: readonly number[]): Crop {
  if (!uv || !used.length) return { left: 0, top: 0, span: 1 };
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const i of used) {
    const u = uv.getX(i), v = uv.getY(i);
    left = Math.min(left, u); right = Math.max(right, u);
    top = Math.min(top, v); bottom = Math.max(bottom, v);
  }
  // A square keeps the frame of a normal map upright.
  const span = Math.max(right - left, bottom - top, 1e-4);
  return span <= MAX_COPIES ? { left, top, span } : { left: Math.floor(left), top: Math.floor(top), span: 1 };
}

/** A shape with its piece and its tile. */
export interface Placement { readonly shape: Shape; readonly piece: Piece; readonly tile: Tile }

/** Smallest tile: this many of them fit on each side. */
const CELLS = 16;
/** A face needs finer pixels than cloth. */
const SKIN_SHARE = 2;

/** Tiles for shapes of these sizes. Each side is half of the one before, so all of them fit
 * without gaps, and a large shape gets more pixels than a small one. */
export function tilesFor(areas: readonly number[]): Tile[] {
  const sum = areas.reduce((total, area) => total + area, 0) || 1;
  const sides = areas.map(area => Math.sqrt(area / sum));
  let cells: number[] = [];
  for (let scale = 2; ; scale *= 0.92) {
    cells = sides.map(side => Math.min(Math.max(2 ** Math.floor(Math.log2(side * scale * CELLS)), 1), CELLS));
    if (cells.reduce((total, side) => total + side * side, 0) <= CELLS * CELLS || cells.every(side => side === 1)) break;
  }
  const tiles: Tile[] = [];
  let at = 0;
  for (const i of areas.map((_, i) => i).sort((a, b) => cells[b] - cells[a])) {
    // Every other bit of the number is the column, and the others are the row.
    let x = 0, y = 0;
    for (let bit = 0; bit < 4; bit++) { x |= (at >> 2 * bit & 1) << bit; y |= (at >> 2 * bit + 1 & 1) << bit; }
    tiles[i] = { x: x / CELLS, y: y / CELLS, size: cells[i] / CELLS };
    at = (at + cells[i] * cells[i]) % (CELLS * CELLS);
  }
  return tiles;
}

/** The pieces of all shapes with the tiles of a player's picture. */
export function* placing(shapes: readonly Shape[], isSkin: (material: THREE.Material) => boolean): Work<Placement[]> {
  const all: Piece[] = [];
  for (const shape of shapes) all.push(yield* pieceOf(shape));
  const tiles = tilesFor(all.map(({ area }, i) => area * (isSkin(shapes[i].material) ? SKIN_SHARE : 1)));
  return all.map((piece, i) => ({ shape: shapes[i], piece, tile: tiles[i] }));
}

/** Corners of the fine and of the coarse triangles, which lie one after the other. */
export interface Merged { readonly geometry: THREE.BufferGeometry; readonly fine: number; readonly coarse: number }

/** One geometry from all shapes. `place` is where the picture of the player lies in that of
 * its group, and `row` the row of its bones. */
export function* merging(placements: readonly Placement[], place: Tile, row: number): Work<Merged> {
  let count = 0, fine = 0, coarse = 0;
  for (const { piece } of placements) { count += piece.uv.length / 2; fine += piece.index.length; coarse += piece.coarse.length; }
  const position = new Float32Array(count * 3), normal = new Int8Array(count * 4), uv = new Float32Array(count * 2), paint = new Uint8Array(count * 4);
  const bones = new Uint8Array(count * 4), weights = new Uint8Array(count * 4), index = new Uint32Array(fine + coarse);
  let first = 0, corner = 0, late = fine;
  for (const { shape: { bone, place: rest }, piece, tile } of placements) {
    const own = piece.uv.length / 2, size = tile.size * place.size, left = place.x + tile.x * place.size, top = place.y + tile.y * place.size;
    if (rest) _turn.setFromMatrix4(rest);
    position.set(piece.position, first * 3);
    if (piece.bones) bones.set(piece.bones, first * 4);
    if (piece.weights) weights.set(piece.weights, first * 4);
    for (let i = 0; i < own; i++) {
      if (i % STRIDE === 0) yield;
      const at = first + i;
      for (let k = 0; k < 3; k++) paint[at * 4 + k] = piece.color[i * 3 + k];
      paint[at * 4 + 3] = row;
      _normal.fromArray(piece.normal, i * 3);
      if (rest) {
        _point.fromArray(piece.position, i * 3).applyMatrix4(rest).toArray(position, at * 3);
        _normal.applyMatrix3(_turn).normalize();
      }
      normal[at * 4] = _normal.x * 127;
      normal[at * 4 + 1] = _normal.y * 127;
      normal[at * 4 + 2] = _normal.z * 127;
      uv[at * 2] = left + piece.uv[i * 2] * size;
      uv[at * 2 + 1] = top + piece.uv[i * 2 + 1] * size;
      if (bone !== undefined) { bones[at * 4] = bone; weights[at * 4] = 255; }
    }
    for (let i = 0; i < piece.index.length; i++) index[corner + i] = first + piece.index[i];
    for (let i = 0; i < piece.coarse.length; i++) index[late + i] = first + piece.coarse[i];
    first += own;
    corner += piece.index.length;
    late += piece.coarse.length;
  }
  return { geometry: mergedOf(position, normal, uv, paint, bones, weights, index), fine, coarse };
}

function mergedOf(position: Float32Array, normal: Int8Array, uv: Float32Array, paint: Uint8Array, bones: Uint8Array, weights: Uint8Array, index: Uint32Array): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(position, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(normal, 4, true));
  geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geometry.setAttribute('paint', new THREE.BufferAttribute(paint, 4, true));
  // As shares of 255. For whole numbers the driver would have to make another shader.
  geometry.setAttribute('skinIndex', new THREE.BufferAttribute(bones, 4, true));
  geometry.setAttribute('skinWeight', new THREE.BufferAttribute(weights, 4, true));
  geometry.setIndex(new THREE.BufferAttribute(index, 1));
  return geometry;
}

/** A merged geometry without contents, which tells the kinds of its numbers. */
export const emptyMerged = (): THREE.BufferGeometry =>
  mergedOf(new Float32Array(0), new Int8Array(0), new Float32Array(0), new Uint8Array(0), new Uint8Array(0), new Uint8Array(0), new Uint32Array(0));
