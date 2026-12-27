import * as THREE from 'three';

/** A rectangle or triangle on the ground in renderer space, such as a foundation. */
export interface Footprint {
  readonly x: number;
  readonly z: number;
  /** Turn around the up axis in radians, as in `Object3D.rotation.y`. */
  readonly yaw: number;
  /** Half of a side in metres. The triangle has three equal sides; its place is the
   * middle of the first one, and it lies on the positive z side of it. */
  readonly half: number;
  readonly triangle?: boolean;
}

/** Half of the side of every foundation. */
const FOUNDATION_HALF = 1.5;

/** The footprint of a building part, or null when it does not lie on the ground.
 * `matrix` is its transform in renderer space. */
export function foundationFootprint(prefabName: string | null | undefined, matrix: THREE.Matrix4): Footprint | null {
  if (prefabName !== 'foundation' && prefabName !== 'foundation.triangle') return null;
  const { elements } = matrix;
  return { x: elements[12], z: elements[14], yaw: Math.atan2(elements[8], elements[10]), half: FOUNDATION_HALF, triangle: prefabName === 'foundation.triangle' };
}

/** Metres from a footprint to a point that lies `dx` and `dz` from its place. It is
 * negative inside. */
function metresBeside({ half, triangle }: Footprint, cos: number, sin: number, dx: number, dz: number): number {
  const ownX = Math.abs(dx * cos - dz * sin), ownZ = dx * sin + dz * cos;
  return triangle
    ? Math.max(-ownZ, (ownX - half) * Math.sqrt(3) / 2 + ownZ / 2)
    : Math.max(ownX, Math.abs(ownZ)) - half;
}

/** Metres along one side of a cell of `Footprints`. */
const CELL = 4;

/** The footprints of a world by the keys of its entities. */
export class Footprints {
  /** Grows whenever a footprint was added, moved, or removed. */
  version = 0;
  private readonly parts = new Map<string, Footprint>();
  /** The same footprints by the square that their place lies in. */
  private readonly cells = new Map<string, Set<Footprint>>();

  values(): Iterable<Footprint> { return this.parts.values(); }

  /** Take over the state of an entity, which may be anything. */
  put(key: string, prefabName: string | null | undefined, matrix: THREE.Matrix4 | null): void {
    const next = matrix && foundationFootprint(prefabName, matrix);
    if (!next) { this.remove(key); return; }
    const last = this.parts.get(key);
    if (last && last.x === next.x && last.z === next.z && last.yaw === next.yaw && last.triangle === next.triangle) return;
    if (last) this.leaveCell(last);
    this.parts.set(key, next);
    const cell = cellOf(next.x, next.z);
    const members = this.cells.get(cell);
    if (members) members.add(next);
    else this.cells.set(cell, new Set([next]));
    this.version++;
  }

  remove(key: string): void {
    const last = this.parts.get(key);
    if (!last) return;
    this.parts.delete(key);
    this.leaveCell(last);
    this.version++;
  }

  /** True when a point is on a footprint or less than `margin` metres beside one. The
   * margin is at most a metre, so that the cells around the point are enough. */
  covers(x: number, z: number, margin: number): boolean {
    for (let column = -1; column <= 1; column++) {
      for (let row = -1; row <= 1; row++) {
        for (const part of this.cells.get(cellOf(x + column * CELL, z + row * CELL)) ?? []) {
          if (metresBeside(part, Math.cos(part.yaw), Math.sin(part.yaw), x - part.x, z - part.z) < margin) return true;
        }
      }
    }
    return false;
  }

  private leaveCell(part: Footprint): void {
    const cell = cellOf(part.x, part.z);
    const members = this.cells.get(cell);
    if (members?.delete(part) && members.size === 0) this.cells.delete(cell);
  }

  clear(): void {
    if (this.parts.size === 0) return;
    this.parts.clear();
    this.cells.clear();
    this.version++;
  }
}

function cellOf(x: number, z: number): string { return `${Math.floor(x / CELL)} ${Math.floor(z / CELL)}`; }

/** Texels along one side of the mask. */
export const MASK_SIDE = 320;
/** The mask moves in steps of this many metres. */
const MASK_STEP = 8;
/** Metres beside a footprint that stay free, and those in which the grass comes back. */
const FREE = 0.3;
const FADE = 0.5;

/** Where footprints keep the grass away, for the surroundings of the camera. */
export class GrassMask {
  /** 1 in a footprint, 0 where grass may stand. */
  readonly texture: THREE.DataTexture;
  /** Renderer-space x and z of the first corner, and the size in metres. */
  readonly place = new THREE.Vector3();
  private readonly texels = new Uint8Array(MASK_SIDE * MASK_SIDE);
  private footprints: readonly Footprints[] = [];
  /** Versions of the footprints that the mask shows. */
  private shown: readonly number[] = [];
  private stale = false;
  private empty = true;

  constructor(radius: number) {
    this.setRadius(radius);
    this.texture = new THREE.DataTexture(this.texels, MASK_SIDE, MASK_SIDE, THREE.RedFormat);
    this.texture.minFilter = this.texture.magFilter = THREE.LinearFilter;
    this.texture.needsUpdate = true;
  }

  /** Reach at least this many metres in every direction. */
  setRadius(radius: number): void {
    const size = 2 * (radius + MASK_STEP);
    if (size === this.place.z) return;
    this.place.z = size;
    this.stale = true;
  }

  /** Metres along one side of a texel. */
  get texel(): number { return this.place.z / MASK_SIDE; }

  set(footprints: readonly Footprints[]): void {
    if (footprints.length !== this.footprints.length || footprints.some((group, index) => group !== this.footprints[index])) this.stale = true;
    this.footprints = footprints;
  }

  /** Follow the camera. Costs nothing while neither it nor a footprint has moved. */
  update(x: number, z: number): void {
    const half = this.place.z / 2;
    const left = Math.round(x / MASK_STEP) * MASK_STEP - half, top = Math.round(z / MASK_STEP) * MASK_STEP - half;
    const changed = this.stale || this.footprints.some(({ version }, index) => version !== this.shown[index]);
    if (!changed && left === this.place.x && top === this.place.y) return;
    this.stale = false;
    this.shown = this.footprints.map(({ version }) => version);
    this.place.x = left;
    this.place.y = top;
    const wasEmpty = this.empty;
    if (!wasEmpty) this.texels.fill(0);
    this.empty = true;
    for (const group of this.footprints) for (const footprint of group.values()) this.stamp(footprint);
    if (!this.empty || !wasEmpty) this.texture.needsUpdate = true;
  }

  dispose(): void { this.texture.dispose(); }

  private stamp(footprint: Footprint): void {
    const { x, z, yaw, half, triangle } = footprint, { texel } = this;
    const reach = half * (triangle ? Math.sqrt(3) : Math.SQRT2) + FREE + FADE;
    const centerX = x - this.place.x, centerZ = z - this.place.y;
    const first = (center: number): number => Math.max(0, Math.ceil((center - reach) / texel - 0.5));
    const last = (center: number): number => Math.min(MASK_SIDE - 1, Math.floor((center + reach) / texel - 0.5));
    const cos = Math.cos(yaw), sin = Math.sin(yaw);
    for (let row = first(centerZ); row <= last(centerZ); row++) {
      for (let column = first(centerX); column <= last(centerX); column++) {
        const dx = (column + 0.5) * texel - centerX, dz = (row + 0.5) * texel - centerZ;
        const beside = metresBeside(footprint, cos, sin, dx, dz);
        const value = Math.round(255 * Math.min(1, Math.max(0, 1 - (beside - FREE) / FADE)));
        const at = row * MASK_SIDE + column;
        if (value <= this.texels[at]!) continue;
        this.texels[at] = value;
        this.empty = false;
      }
    }
  }
}
