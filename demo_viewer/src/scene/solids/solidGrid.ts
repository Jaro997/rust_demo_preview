import * as THREE from 'three';
import type { Hit, SolidShape } from './solidShape.ts';

/** One thing that stops a look. */
export interface Solid {
  /** Its triangles, or undefined while there is nothing in the way. */
  readonly shape: () => SolidShape | undefined;
  readonly matrix: THREE.Matrix4;
}

interface Point { readonly x: number; readonly y: number; readonly z: number }

interface Entry {
  solid: Solid;
  /** The cells that it reaches into. */
  x0: number; x1: number; y0: number; y1: number; z0: number; z1: number;
  /** Number of the last ray that has tested it. */
  ray: number;
  /** The shape that the rest belongs to. */
  shape?: SolidShape;
  /** From the world to the frame of the model. */
  inverse?: THREE.Matrix4;
  /** Sphere around it in the world. */
  x: number; y: number; z: number; radius: number;
}

/** A small number is a fast key. Cells very far from each other may share one. */
const keyOf = (x: number, y: number, z: number): number => (x & 0x7ff) << 19 | (z & 0x7ff) << 8 | y & 0xff;

const _from = new THREE.Vector3();
const _way = new THREE.Vector3();
const _middle = new THREE.Vector3();

/** Solid things by their place, so that a ray meets only those on its way. */
export class SolidGrid {
  private readonly side: number;
  private readonly entries = new Map<string, Entry>();
  private readonly cells = new Map<number, Entry[]>();
  private ray = 0;

  /** `side` is the length of a cell in metres. */
  constructor(side: number) { this.side = side; }

  get size(): number { return this.entries.size; }

  /** Take in a thing that lies within `reach` metres of a place, or move it there. */
  put(key: string, solid: Solid, { x, y, z }: Point, reach: number): void {
    const { side } = this, cell = (at: number): number => Math.floor(at / side);
    const x0 = cell(x - reach), x1 = cell(x + reach), y0 = cell(y - reach), y1 = cell(y + reach), z0 = cell(z - reach), z1 = cell(z + reach);
    const known = this.entries.get(key);
    if (known && known.x0 === x0 && known.x1 === x1 && known.y0 === y0 && known.y1 === y1 && known.z0 === z0 && known.z1 === z1) {
      known.solid = solid;
      known.shape = undefined;
      return;
    }
    if (known) this.remove(key);
    const entry: Entry = { solid, x0, x1, y0, y1, z0, z1, ray: 0, x: 0, y: 0, z: 0, radius: 0 };
    this.entries.set(key, entry);
    eachCell(entry, id => {
      const things = this.cells.get(id);
      if (things) things.push(entry);
      else this.cells.set(id, [entry]);
    });
  }

  remove(key: string): void {
    const entry = this.entries.get(key);
    if (!entry) return;
    this.entries.delete(key);
    eachCell(entry, id => {
      const things = this.cells.get(id)!, last = things.pop()!;
      if (things.length === 0) this.cells.delete(id);
      else if (last !== entry) things[things.indexOf(entry)] = last;
    });
  }

  /** Shorten `hit` to the first thing on the way from a point along a unit vector. */
  cast(from: Readonly<THREE.Vector3>, way: Readonly<THREE.Vector3>, hit: Hit): void {
    const { side } = this;
    this.ray++;
    let x = Math.floor(from.x / side), y = Math.floor(from.y / side), z = Math.floor(from.z / side);
    /** Distances to the next cell in each direction. */
    let toX = border(x, side, from.x, way.x), toY = border(y, side, from.y, way.y), toZ = border(z, side, from.z, way.z);
    for (let at = 0; at < hit.distance;) {
      const things = this.cells.get(keyOf(x, y, z));
      if (things) for (const entry of things) if (entry.ray !== this.ray) this.test(entry, from, way, hit);
      at = Math.min(toX, toY, toZ);
      if (at === toX) { x += Math.sign(way.x); toX += side / Math.abs(way.x); }
      else if (at === toY) { y += Math.sign(way.y); toY += side / Math.abs(way.y); }
      else { z += Math.sign(way.z); toZ += side / Math.abs(way.z); }
    }
  }

  private test(entry: Entry, from: Readonly<THREE.Vector3>, way: Readonly<THREE.Vector3>, hit: Hit): void {
    entry.ray = this.ray;
    if (entry.shape && misses(entry, from, way, hit.distance)) return;
    const shape = entry.solid.shape();
    if (!shape) return;
    if (shape !== entry.shape) {
      settle(entry, shape);
      if (misses(entry, from, way, hit.distance)) return;
    }
    const inverse = entry.inverse ??= new THREE.Matrix4().copy(entry.solid.matrix).invert();
    const { elements: m } = inverse;
    _from.copy(from).applyMatrix4(inverse);
    // Without a new length, so that distances stay those of the world.
    _way.set(m[0] * way.x + m[4] * way.y + m[8] * way.z, m[1] * way.x + m[5] * way.y + m[9] * way.z, m[2] * way.x + m[6] * way.y + m[10] * way.z);
    if (!shape.cast(_from, _way, hit)) return;
    const { x, y, z } = hit;
    hit.x = m[0] * x + m[1] * y + m[2] * z;
    hit.y = m[4] * x + m[5] * y + m[6] * z;
    hit.z = m[8] * x + m[9] * y + m[10] * z;
  }
}

function eachCell({ x0, x1, y0, y1, z0, z1 }: Entry, visit: (id: number) => void): void {
  for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) for (let y = y0; y <= y1; y++) visit(keyOf(x, y, z));
}

/** Way along one axis from a place in a cell to the next cell. */
function border(cell: number, side: number, from: number, step: number): number {
  return step === 0 ? Infinity : ((cell + (step > 0 ? 1 : 0)) * side - from) / step;
}

/** Take over the size of a shape that has loaded or is another one than before. */
function settle(entry: Entry, shape: SolidShape): void {
  const { matrix } = entry.solid, [x, y, z, radius] = shape.sphere;
  _middle.set(x, y, z).applyMatrix4(matrix);
  entry.shape = shape;
  entry.inverse = undefined;
  entry.x = _middle.x;
  entry.y = _middle.y;
  entry.z = _middle.z;
  entry.radius = radius * matrix.getMaxScaleOnAxis();
}

function misses(entry: Entry, from: Readonly<THREE.Vector3>, way: Readonly<THREE.Vector3>, far: number): boolean {
  const x = entry.x - from.x, y = entry.y - from.y, z = entry.z - from.z, { radius } = entry;
  const along = x * way.x + y * way.y + z * way.z;
  return along < -radius || along - radius > far || x * x + y * y + z * z - along * along > radius * radius;
}
