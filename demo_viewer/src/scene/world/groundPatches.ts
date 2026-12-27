import * as THREE from 'three';
import type { GroundData } from '../../replay/groundTypes.ts';

/** Cells along one side of a patch, whatever its size. */
export const PATCH_CELLS = 32;
/** Patches of a size reach to this many times their side. There they have the shape of
 * the next larger size. */
export const REACH = 4.4;
/** From here on a patch takes that shape. The next smaller size ends before: at half of
 * the reach, and at most the diagonal of a patch behind it. */
export const MORPH_START = REACH / 2 + 1.42;
const MAX_PATCHES = 1024;

/** Moves the vertices of a patch. A point of the ground has its height by its place and
 * its distance only, so patches fit together without gaps and nothing jumps. */
export const PATCH_GLSL = /* glsl */`
/** First column and row, step, and nothing. */
attribute vec4 patchPlace;
uniform sampler2D groundHeights;
uniform float groundSize;
/** Camera above the map, with its height above the ground. */
uniform vec3 patchEye;
vec3 patchPosition() {
  float last = float( textureSize( groundHeights, 0 ).x - 1 );
  float metres = groundSize / last;
  vec2 cell = min( patchPlace.xy + position.xy * patchPlace.z, last );
  vec2 place = cell * metres - groundSize * 0.5;
  float away = max( distance( vec2( - place.x, place.y ), patchEye.xz ), patchEye.y );
  float side = ${PATCH_CELLS.toFixed(1)} * patchPlace.z * metres;
  float morph = clamp( ( away / side - ${MORPH_START.toFixed(2)} ) / ${(REACH - MORPH_START).toFixed(2)}, 0.0, 1.0 );
  cell = min( patchPlace.xy + ( position.xy - mod( position.xy, 2.0 ) * morph ) * patchPlace.z, last );
  place = cell * metres - groundSize * 0.5;
  return vec3( - place.x, textureLod( groundHeights, ( cell + 0.5 ) / ( last + 1.0 ), 0.0 ).r, place.y );
}
`;

/** Lowest and highest metre of every patch, for each size from the smallest. */
export function patchRanges({ heightSide, heights, heightScale, heightOffset }: GroundData): Float32Array[] {
  const last = heightSide - 1;
  let side = 1;
  while (side * PATCH_CELLS < last) side *= 2;
  const first = new Float32Array(side * side * 2);
  for (let row = 0; row < side; row++) {
    for (let column = 0; column < side; column++) {
      let low = Infinity, high = -Infinity;
      for (let j = 0; j <= PATCH_CELLS; j++) {
        const from = Math.min(last, row * PATCH_CELLS + j) * heightSide;
        for (let i = 0; i <= PATCH_CELLS; i++) {
          const height = heights[from + Math.min(last, column * PATCH_CELLS + i)]!;
          if (height < low) low = height;
          if (height > high) high = height;
        }
      }
      first.set([low * heightScale + heightOffset, high * heightScale + heightOffset], (row * side + column) * 2);
    }
  }
  const ranges = [first];
  for (; side > 1; side /= 2) {
    const fine = ranges.at(-1)!, half = side / 2, coarse = new Float32Array(half * half * 2);
    for (let row = 0; row < half; row++) {
      for (let column = 0; column < half; column++) {
        const at = [0, 1, side, side + 1].map(offset => ((row * 2) * side + column * 2 + offset) * 2);
        coarse.set([Math.min(...at.map(k => fine[k]!)), Math.max(...at.map(k => fine[k + 1]!))], (row * half + column) * 2);
      }
    }
    ranges.push(coarse);
  }
  return ranges;
}

/** Call `take` for the patches that cover the map: small ones near the eye, larger ones
 * farther away. */
export function selectPatches(worldSize: number, cells: number, sizes: number, eye: { x: number; y: number; z: number }, seen: (size: number, column: number, row: number) => boolean,
  take: (size: number, column: number, row: number) => void): void {
  const metres = worldSize / cells, half = worldSize / 2;
  const visit = (size: number, column: number, row: number): void => {
    const side = PATCH_CELLS * 2 ** size * metres;
    // Native x runs against the renderer's.
    const left = half - (column + 1) * side, top = row * side - half;
    if (column * side >= worldSize || row * side >= worldSize || !seen(size, column, row)) return;
    const away = Math.max(eye.y, Math.hypot(Math.max(left - eye.x, 0, eye.x - left - side), Math.max(top - eye.z, 0, eye.z - top - side)));
    if (size === 0 || away >= REACH * side / 2) { take(size, column, row); return; }
    for (let child = 0; child < 4; child++) visit(size - 1, column * 2 + child % 2, row * 2 + (child >> 1));
  };
  visit(sizes - 1, 0, 0);
}

/** The grid of one patch. Its triangles face up in renderer space. */
export function patchGrid(): { position: Float32Array<ArrayBuffer>; index: Uint16Array<ArrayBuffer> } {
  const row = PATCH_CELLS + 1;
  const position = new Float32Array(row * row * 3);
  for (let k = 0; k < row * row; k++) position.set([k % row, Math.floor(k / row), 0], k * 3);
  const index = new Uint16Array(PATCH_CELLS * PATCH_CELLS * 6);
  let at = 0;
  // Short runs keep the vertices of the last row in the cache of the graphics card.
  for (let run = 0; run < PATCH_CELLS; run += 16) {
    for (let j = 0; j < PATCH_CELLS; j++) {
      for (let i = run; i < run + 16; i++) {
        const a = j * row + i;
        index.set([a, a + 1, a + row, a + 1, a + row + 1, a + row], at);
        at += 6;
      }
    }
  }
  return { position, index };
}

/** The patches that one frame draws, in one draw call. */
export class GroundPatches {
  readonly geometry = new THREE.InstancedBufferGeometry();
  private readonly eye: THREE.Vector3;
  private readonly places = new THREE.InstancedBufferAttribute(new Float32Array(MAX_PATCHES * 4), 4);
  private readonly ranges: Float32Array[];
  private readonly cells: number;
  private readonly worldSize: number;
  private readonly box = new THREE.Box3();

  /** `eye` is the uniform `patchEye` of the materials. */
  constructor(ground: GroundData, eye: THREE.Vector3) {
    this.eye = eye;
    this.ranges = patchRanges(ground);
    this.cells = ground.heightSide - 1;
    this.worldSize = ground.worldSize;
    const { position, index } = patchGrid();
    const positions = new THREE.BufferAttribute(position, 3);
    this.places.setUsage(THREE.DynamicDrawUsage);
    this.geometry.setAttribute('position', positions);
    // No shader reads it, but without one the renderer shades every triangle flat.
    this.geometry.setAttribute('normal', positions);
    this.geometry.setAttribute('patchPlace', this.places);
    this.geometry.setIndex(new THREE.BufferAttribute(index, 1));
    this.geometry.instanceCount = 0;
  }

  /** `altitude` is the height of the camera above the ground. */
  update(camera: THREE.Vector3, altitude: number, planes: ArrayLike<number>): void {
    const { ranges, worldSize, cells, box } = this;
    const eye = this.eye.set(camera.x, Math.max(altitude, 0), camera.z);
    const array = this.places.array as Float32Array;
    let count = 0;
    const metres = worldSize / cells, half = worldSize / 2, perSide = Math.sqrt(ranges[0]!.length / 2);
    const seen = (size: number, column: number, row: number): boolean => {
      const side = PATCH_CELLS * 2 ** size * metres, at = (row * (perSide >> size) + column) * 2;
      box.min.set(half - (column + 1) * side, ranges[size]![at]!, row * side - half);
      box.max.set(half - column * side, ranges[size]![at + 1]!, (row + 1) * side - half);
      return inView(box, planes);
    };
    selectPatches(worldSize, cells, ranges.length, eye, seen, (size, column, row) => {
      if (count === MAX_PATCHES) return;
      const step = 2 ** size;
      array[count * 4] = column * PATCH_CELLS * step;
      array[count * 4 + 1] = row * PATCH_CELLS * step;
      array[count * 4 + 2] = step;
      count++;
    });
    this.geometry.instanceCount = count;
    this.places.clearUpdateRanges();
    this.places.addUpdateRange(0, count * 4);
    this.places.needsUpdate = true;
  }

  dispose(): void { this.geometry.dispose(); }
}

/** Whether some part of a box is inside of all planes, given as x, y, z, w. */
export function inView({ min, max }: THREE.Box3, planes: ArrayLike<number>): boolean {
  for (let k = 0; k < planes.length; k += 4) {
    const x = planes[k]!, y = planes[k + 1]!, z = planes[k + 2]!;
    if (x * (x > 0 ? max.x : min.x) + y * (y > 0 ? max.y : min.y) + z * (z > 0 ? max.z : min.z) + planes[k + 3]! < 0) return false;
  }
  return true;
}
