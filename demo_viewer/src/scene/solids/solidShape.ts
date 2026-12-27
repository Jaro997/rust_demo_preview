import type * as THREE from 'three';

/** A box with at most this many triangles is not divided further. */
const FEW = 8;
/** A ray that is this parallel to a triangle does not hit it. */
const PARALLEL = 1e-12;

/** Stands for a step of zero, by which nobody can divide. */
const NEARLY_ZERO = 1e-30;

/** What a ray has hit so far. `distance` starts as the length of the ray. */
export interface Hit {
  /** In lengths of the direction. */
  distance: number;
  /** Direction away from the surface, of any length and to any of its two sides. */
  x: number;
  y: number;
  z: number;
}

/** A box around some of the triangles. It is divided when the first ray meets it. */
class Box {
  readonly start: number;
  readonly end: number;
  x0 = Infinity; y0 = Infinity; z0 = Infinity;
  x1 = -Infinity; y1 = -Infinity; z1 = -Infinity;
  low: Box | null = null;
  high: Box | null = null;

  constructor({ corners, order }: Triangles, start: number, end: number) {
    this.start = start;
    this.end = end;
    for (let i = start; i < end; i++) {
      for (let at = order[i] * 9, last = at + 9; at < last; at += 3) {
        const x = corners[at], y = corners[at + 1], z = corners[at + 2];
        if (x < this.x0) this.x0 = x;
        if (y < this.y0) this.y0 = y;
        if (z < this.z0) this.z0 = z;
        if (x > this.x1) this.x1 = x;
        if (y > this.y1) this.y1 = y;
        if (z > this.z1) this.z1 = z;
      }
    }
  }
}

/** Nine numbers for each triangle, and the triangles in the order of the boxes. */
interface Triangles { readonly corners: Float32Array; readonly order: Uint32Array }

/** The triangles of a model in boxes within boxes, so that a ray tests only a few. */
export class SolidShape implements Triangles {
  readonly corners: Float32Array;
  readonly order: Uint32Array;
  /** Middle and radius of a sphere around everything. */
  readonly sphere: readonly [x: number, y: number, z: number, radius: number];
  private readonly root: Box;

  constructor(geometries: readonly THREE.BufferGeometry[]) {
    this.corners = cornersOf(geometries);
    this.order = Uint32Array.from({ length: this.corners.length / 9 }, (_, i) => i);
    const box = this.root = new Box(this, 0, this.order.length);
    this.sphere = box.end === 0 ? [0, 0, 0, 0] :
      [(box.x0 + box.x1) / 2, (box.y0 + box.y1) / 2, (box.z0 + box.z1) / 2, Math.hypot(box.x1 - box.x0, box.y1 - box.y0, box.z1 - box.z0) / 2];
  }

  /** Test a ray in the frame of the model. True when it hits something nearer than `hit`,
   * which is then up to date. Both sides of a triangle count. */
  cast(from: Readonly<THREE.Vector3>, way: Readonly<THREE.Vector3>, hit: Hit): boolean {
    const before = hit.distance;
    if (this.root.end > 0 && reach(this.root, from, way) < before) this.enter(this.root, from, way, hit);
    return hit.distance < before;
  }

  private enter(box: Box, from: Readonly<THREE.Vector3>, way: Readonly<THREE.Vector3>, hit: Hit): void {
    if (box.end - box.start <= FEW) { this.test(box, from, way, hit); return; }
    if (!box.low || !box.high) this.divide(box);
    const low = box.low!, high = box.high!;
    const lowAt = reach(low, from, way), highAt = reach(high, from, way);
    const [near, far, nearAt, farAt] = lowAt <= highAt ? [low, high, lowAt, highAt] : [high, low, highAt, lowAt];
    if (nearAt < hit.distance) this.enter(near, from, way, hit);
    if (farAt < hit.distance) this.enter(far, from, way, hit);
  }

  private test({ start, end }: Box, from: Readonly<THREE.Vector3>, way: Readonly<THREE.Vector3>, hit: Hit): void {
    const { corners, order } = this;
    for (let i = start; i < end; i++) {
      const at = order[i] * 9;
      const ax = corners[at], ay = corners[at + 1], az = corners[at + 2];
      const bx = corners[at + 3] - ax, by = corners[at + 4] - ay, bz = corners[at + 5] - az;
      const cx = corners[at + 6] - ax, cy = corners[at + 7] - ay, cz = corners[at + 8] - az;
      const px = way.y * cz - way.z * cy, py = way.z * cx - way.x * cz, pz = way.x * cy - way.y * cx;
      const area = bx * px + by * py + bz * pz;
      if (Math.abs(area) < PARALLEL) continue;
      const tx = from.x - ax, ty = from.y - ay, tz = from.z - az;
      const u = (tx * px + ty * py + tz * pz) / area;
      if (u < 0 || u > 1) continue;
      const qx = ty * bz - tz * by, qy = tz * bx - tx * bz, qz = tx * by - ty * bx;
      const v = (way.x * qx + way.y * qy + way.z * qz) / area;
      if (v < 0 || u + v > 1) continue;
      const distance = (cx * qx + cy * qy + cz * qz) / area;
      if (distance <= 0 || distance >= hit.distance) continue;
      hit.distance = distance;
      hit.x = by * cz - bz * cy;
      hit.y = bz * cx - bx * cz;
      hit.z = bx * cy - by * cx;
    }
  }

  /** Divide the triangles of a box at the middle of its longest side. */
  private divide(box: Box): void {
    const { corners, order } = this, { start, end } = box;
    const x = box.x1 - box.x0, y = box.y1 - box.y0, z = box.z1 - box.z0;
    const axis = x >= y && x >= z ? 0 : y >= z ? 1 : 2;
    const middle = [box.x0 + x / 2, box.y0 + y / 2, box.z0 + z / 2][axis] * 3;
    let split = start;
    for (let i = start; i < end; i++) {
      const at = order[i] * 9 + axis;
      if (corners[at] + corners[at + 3] + corners[at + 6] >= middle) continue;
      const other = order[split];
      order[split++] = order[i];
      order[i] = other;
    }
    // Large triangles can all have their middle on one side.
    if (split === start || split === end) split = (start + end) >>> 1;
    box.low = new Box(this, start, split);
    box.high = new Box(this, split, end);
  }
}

/** Where a ray enters a box, or infinity when it misses it. */
function reach(box: Box, from: Readonly<THREE.Vector3>, way: Readonly<THREE.Vector3>): number {
  const x = way.x || NEARLY_ZERO, y = way.y || NEARLY_ZERO, z = way.z || NEARLY_ZERO;
  const x0 = (box.x0 - from.x) / x, x1 = (box.x1 - from.x) / x;
  const y0 = (box.y0 - from.y) / y, y1 = (box.y1 - from.y) / y;
  const z0 = (box.z0 - from.z) / z, z1 = (box.z1 - from.z) / z;
  const near = Math.max(0, x0 < x1 ? x0 : x1, y0 < y1 ? y0 : y1, z0 < z1 ? z0 : z1);
  const far = Math.min(x0 > x1 ? x0 : x1, y0 > y1 ? y0 : y1, z0 > z1 ? z0 : z1);
  return near <= far ? near : Infinity;
}

function cornersOf(geometries: readonly THREE.BufferGeometry[]): Float32Array {
  const parts = geometries.map(geometry => {
    const position = geometry.getAttribute('position'), { index, drawRange: { start, count } } = geometry;
    const end = Math.min(start + count, index?.count ?? position.count);
    return { position, index, start, end: start + Math.floor((end - start) / 3) * 3 };
  });
  const corners = new Float32Array(parts.reduce((sum, { start, end }) => sum + Math.max(0, end - start) * 3, 0));
  let at = 0;
  for (const { position, index, start, end } of parts) for (let i = start; i < end; i++) {
    const vertex = index ? index.getX(i) : i;
    corners[at++] = position.getX(vertex);
    corners[at++] = position.getY(vertex);
    corners[at++] = position.getZ(vertex);
  }
  return corners;
}
