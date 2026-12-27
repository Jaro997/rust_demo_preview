import * as THREE from 'three';
import type { CullView } from '../cullView.ts';
import type { ModelLevel, ModelPart } from '../modelParts.ts';
import type { DrawLimits } from '../instanceBatch.ts';
import { PooledSet, type DrawPool, type StagePart } from '../drawPool.ts';

/** Instances of one model that can throw a shadow. */
export interface CasterSource {
  readonly parts: readonly ModelPart[];
  readonly levels: readonly ModelLevel[];
  readonly count: number;
  /** Matrices of all instances, 16 numbers each. */
  readonly matrices: Float32Array;
  /** World-space bounding spheres: x, y, z, radius. */
  readonly spheres: Float32Array;
  readonly limits: DrawLimits;
  /** Grows whenever an instance comes, goes, or moves. */
  readonly revision: number;
  /** How often an instance has moved. */
  readonly moves: number;
  /** The pool that holds the vertices and the matrices of the opaque parts, and the
   * first slot of the source there. */
  readonly pool?: DrawPool;
  readonly firstSlot?: number;
}

/** The casters below each parent object. It saves the renderer a walk through the scene. */
const registry = new WeakMap<THREE.Object3D, Set<CasterSource>>();
/** Grows with each caster that comes or goes. */
let _changes = 0;

export function casterChanges(): number { return _changes; }

export function castersOf(parent: THREE.Object3D): ReadonlySet<CasterSource> | undefined { return registry.get(parent); }

export function addCaster(parent: THREE.Object3D, source: CasterSource): void {
  _changes++;
  const sources = registry.get(parent);
  if (sources) sources.add(source);
  else registry.set(parent, new Set([source]));
}

export function removeCaster(parent: THREE.Object3D, source: CasterSource): void {
  _changes++;
  registry.get(parent)?.delete(source);
}

/** The square around the camera that one shadow map covers, seen from the sun. */
export interface ShadowBox {
  /** Middle in the plane of the map, in metres. */
  x: number;
  y: number;
  /** Middle along the sunlight. It only decides what is too deep to matter. */
  depth: number;
  readonly half: number;
  /** Smallest radius of an instance that casts, in metres. */
  readonly smallest: number;
  /** Largest deviation of a simplified mesh, in metres. */
  readonly deviation: number;
}

/** Axes of the shadow map in the world: right, up, and towards the sun. */
export interface SunAxes { readonly right: THREE.Vector3; readonly up: THREE.Vector3; readonly toSun: THREE.Vector3 }

/** Moves after which a model counts as a moving one. */
const RESTLESS = 2;

/** True for models whose instances move, such as players and vehicles. */
export function isRestless(source: CasterSource): boolean { return source.moves >= RESTLESS; }

/** Glass, lines, and layers without a surface let the light through. */
function casts(material: THREE.Material): boolean {
  return material.visible && !material.transparent && !(material as THREE.MeshBasicMaterial).wireframe;
}

/** The materials that write the depth of a caster. */
export interface DepthMaterials { for(source: THREE.Material, geometry: THREE.BufferGeometry): THREE.Material }

let _slots = new Int32Array(1024);
/** The instances that the last `choose` found. */
let _count = 0;

/** What one model puts into one shadow map. */
export class CasterSet {
  readonly meshes: THREE.InstancedMesh[] = [];
  /** The instances, when the source is in a pool. There are no meshes then. */
  readonly pooled?: PooledSet;
  /** Contents of the map on the screen. Zero is nothing. */
  shown = 0;
  /** Contents of the map in the making. */
  drawn = 0;
  /** The set belongs to the things that move. */
  moving = false;
  /** Revision of the source when somebody looked last. */
  seen = -1;
  private written = 0;
  private readonly source: CasterSource;
  readonly parts: readonly StagePart[];
  private matrix?: THREE.InstancedBufferAttribute;

  constructor(source: CasterSource, box: ShadowBox, materials: DepthMaterials) {
    this.source = source;
    if (source.pool) this.pooled = new PooledSet();
    let level = 0;
    while (level + 1 < source.levels.length && source.levels[level + 1].error <= box.deviation) level++;
    this.parts = source.parts
      .filter(({ material }) => casts(material))
      .map(part => ({ geometry: part.levels[level] ?? part.geometry, material: part.material }))
      .filter(({ geometry }) => geometry.drawRange.count > 0)
      .map(({ geometry, material }) => ({ geometry, material: materials.for(material, geometry) }));
  }

  /** Select the instances inside the box. Returns a number that stands for them and
   * their places, whatever their order. */
  choose(box: ShadowBox, { right, up, toSun }: SunAxes, view: CullView): number {
    const { source: { spheres, count, limits, matrices } } = this;
    _count = 0;
    if (!this.parts.length || count === 0) return 0;
    if (_slots.length < count) _slots = new Int32Array(count * 2);
    const end = limits.pixels > 0 && view.pixels > 0 ? view.pixels / limits.pixels : Infinity;
    const words = new Uint32Array(matrices.buffer);
    let sum = 0;
    for (let slot = 0; slot < count; slot++) {
      const at = slot * 4;
      const radius = spheres[at + 3];
      if (radius < box.smallest) continue;
      const x = spheres[at], y = spheres[at + 1], z = spheres[at + 2];
      const reach = box.half + radius;
      if (Math.abs(right.x * x + right.y * y + right.z * z - box.x) > reach || Math.abs(up.x * x + up.y * y + up.z * z - box.y) > reach) continue;
      if (toSun.x * x + toSun.y * y + toSun.z * z < box.depth - reach) continue;
      if (end !== Infinity || limits.reach !== Infinity) {
        const distance = Math.hypot(x - view.x, y - view.y, z - view.z);
        if (distance >= end * radius || distance > limits.reach + radius) continue;
      }
      _slots[_count++] = slot;
      let hash = 0x811c9dc5;
      for (let k = slot * 16; k < slot * 16 + 15; k++) hash = Math.imul(hash ^ words[k], 0x01000193);
      sum = (sum + (hash ^ hash >>> 15)) >>> 0;
    }
    return _count === 0 ? 0 : sum || 1;
  }

  /** Copy the instances that `choose` has just found into the draw buffer. */
  write(contents: number): void {
    this.drawn = contents;
    // Slots can have changed places although the picture is the same.
    if (this.pooled) { this.pooled.write(_slots, _count, this.source.firstSlot ?? 0); return; }
    if (contents === this.written) return;
    this.written = contents;
    if (_count > (this.matrix?.count ?? 0)) this.grow(_count);
    if (_count > 0) {
      const out = this.matrix!.array as Float32Array;
      const { matrices } = this.source;
      for (let i = 0; i < _count; i++) {
        const from = _slots[i] * 16;
        for (let k = 0; k < 16; k++) out[i * 16 + k] = matrices[from + k];
      }
      this.matrix!.clearUpdateRanges();
      this.matrix!.addUpdateRange(0, _count * 16);
      this.matrix!.needsUpdate = true;
    }
    for (const mesh of this.meshes) mesh.count = _count;
  }

  private grow(count: number): void {
    for (const mesh of this.meshes) mesh.dispose();
    this.meshes.length = 0;
    this.matrix = new THREE.InstancedBufferAttribute(new Float32Array(16 * 2 ** Math.ceil(Math.log2(count))), 16);
    this.matrix.setUsage(THREE.DynamicDrawUsage);
    for (const { geometry, material } of this.parts) {
      const mesh = new THREE.InstancedMesh(geometry, material, 0);
      mesh.instanceMatrix = this.matrix;
      mesh.frustumCulled = false;
      mesh.matrixAutoUpdate = mesh.matrixWorldAutoUpdate = false;
      this.meshes.push(mesh);
    }
  }

  dispose(): void {
    for (const mesh of this.meshes) mesh.dispose();
    this.meshes.length = 0;
  }
}
