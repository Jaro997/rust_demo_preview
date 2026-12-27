import * as THREE from 'three';
import { modelParts, type ModelLevel, type ModelPart } from './modelParts.ts';
import { isOutside, type CullView } from './cullView.ts';
import { CELL_BOUNDS, InstanceCells } from './instanceCells.ts';
import { joinSmallLevels, LevelRange, MAX_LEVELS } from './detailLevels.ts';
import { isSolid, PART, PooledSet, poolOf, type DrawPool } from './drawPool.ts';
import { SolidShape } from './solids/solidShape.ts';
import { addCaster, removeCaster, type CasterSource } from './world/shadowCasters.ts';

/** Smallest instance capacity. */
const MIN_CAPACITY = 8;
/** Capacity that may shrink again after a spike. */
const SHRINK_CAPACITY = 64;

/** An instance shrinks to nothing over this last share of its distance, so that it
 * does not vanish at once. */
const SHRINK_SHARE = 0.12;

/** What a further draw inside the pool costs, as a share of a call of its own. */
const POOLED_SHARE = 0.02;

/** Distances from which instances no longer draw. */
export interface DrawLimits {
  /** Smallest radius on the screen, in pixels. */
  readonly pixels: number;
  /** Largest distance to the near side of an instance, in metres. */
  readonly reach: number;
  /** Deviation of simplified meshes that is always allowed, in pixels, even when the
   * view asks for full detail. */
  readonly deviation: number;
}
export const NO_LIMITS: DrawLimits = { pixels: 0, reach: Infinity, deviation: 0 };

const _center = new THREE.Vector3();

/** The visible instances of a batch at one detail level: one set of instance
 * buffers that every part mesh shares. */
class VisibleSet {
  readonly meshes: THREE.InstancedMesh[] = [];
  count = 0;
  /** Batch slot behind each written instance. */
  slots = new Int32Array(0);
  private matrix!: THREE.InstancedBufferAttribute;
  private color!: THREE.InstancedBufferAttribute;
  /** True while the whole colour buffer holds white. */
  private white = true;
  /** Written range that the GPU has not received yet, in instances. */
  private low = Infinity;
  private high = -1;
  private readonly parent: THREE.Group;
  private readonly parts: readonly ModelPart[];

  constructor(parent: THREE.Group, parts: readonly ModelPart[], renderOrder: number) {
    this.parent = parent;
    this.parts = parts;
    this.allocate(MIN_CAPACITY);
    for (const part of parts) {
      const mesh = new THREE.InstancedMesh(part.geometry, part.material, 0);
      mesh.instanceMatrix = this.matrix;
      mesh.instanceColor = this.color;
      // The batch culls per instance, so the renderer must not test the mesh.
      mesh.frustumCulled = false;
      mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = mesh.matrixWorldAutoUpdate = false;
      mesh.boundingSphere = new THREE.Sphere();
      mesh.visible = false;
      this.meshes.push(mesh);
      parent.add(mesh);
    }
    this.setRenderOrder(renderOrder);
  }

  get capacity(): number { return this.slots.length; }

  private allocate(capacity: number): void {
    this.slots = new Int32Array(capacity).fill(-1);
    this.matrix = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 16), 16).setUsage(THREE.DynamicDrawUsage) as THREE.InstancedBufferAttribute;
    this.color = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 3).fill(1), 3);
    this.white = true;
    this.low = Infinity;
    this.high = -1;
    // The renderer calls this after every upload, also after the first one.
    this.matrix.onUpload(() => { this.low = Infinity; this.high = -1; });
  }

  /** Change the instance capacity. Existing contents are dropped. */
  reserve(capacity: number): void {
    if (capacity === this.capacity) return;
    // Dispose first: the renderer releases the buffers the meshes hold now.
    for (const mesh of this.meshes) mesh.dispose();
    this.allocate(capacity);
    for (const mesh of this.meshes) {
      mesh.instanceMatrix = this.matrix;
      mesh.instanceColor = this.color;
    }
  }

  /** Copy the listed batch slots into the instance buffers. With `reuse`, an entry
   * that already holds the right slot is kept. */
  write(slots: Int32Array, count: number, matrices: Float32Array, colors: Float32Array, tinted: boolean, reuse: boolean, shrunk?: ShrunkInstances): void {
    const out = this.matrix.array as Float32Array;
    const own = this.slots;
    let low = Infinity;
    let high = -1;
    for (let i = 0; i < count; i++) {
      const slot = slots[i];
      const share = shrunk ? shrunk.shares[slot] : 1;
      if (reuse && own[i] === slot && share === 1) continue;
      // The size changes with the camera, so a shrunk entry is written every time.
      own[i] = share === 1 ? slot : -1;
      if (i < low) low = i;
      high = i;
      const to = i * 16;
      const from = slot * 16;
      for (let k = 0; k < 16; k++) out[to + k] = matrices[from + k];
      if (share === 1) continue;
      for (let k = 0; k < 12; k++) out[to + k] *= share;
      for (let k = 0; k < 3; k++) {
        const center = shrunk!.spheres[slot * 4 + k];
        out[to + 12 + k] = center + (out[to + 12 + k] - center) * share;
      }
    }
    // Entries past the end still name slots whose contents may have changed.
    if (!reuse) own.fill(-1, count);
    if (high >= 0) {
      this.low = Math.min(this.low, low);
      this.high = Math.max(this.high, high);
      this.matrix.clearUpdateRanges();
      this.matrix.addUpdateRange(this.low * 16, (this.high - this.low + 1) * 16);
      this.matrix.needsUpdate = true;
    }
    if (tinted || !this.white) this.writeColors(slots, count, colors, tinted);
    this.count = count;
    for (const mesh of this.meshes) {
      mesh.count = count;
      mesh.visible = count > 0;
    }
  }

  private writeColors(slots: Int32Array, count: number, colors: Float32Array, tinted: boolean): void {
    const out = this.color.array as Float32Array;
    if (tinted) {
      for (let i = 0; i < count; i++) for (let k = 0; k < 3; k++) out[i * 3 + k] = colors[slots[i] * 3 + k];
    } else out.fill(1);
    this.white = !tinted;
    this.color.needsUpdate = true;
  }

  /** Depth-sort position of the set: the centre of its visible instances. */
  setCenter(x: number, y: number, z: number): void {
    for (const mesh of this.meshes) mesh.boundingSphere!.center.set(x, y, z);
  }

  setRenderOrder(order: number): void {
    this.meshes.forEach((mesh, index) => {
      mesh.renderOrder = order + ((this.parts[index].material.userData.renderOrder as number | undefined) ?? 0);
    });
  }

  dispose(): void {
    for (const mesh of this.meshes) { this.parent.remove(mesh); mesh.dispose(); }
    this.meshes.length = 0;
  }
}

/** The draws of a batch at one detail level: its opaque parts in the pool, and the
 * others by themselves. */
interface LevelDraws { readonly pooled?: PooledSet; readonly own?: VisibleSet }

/** Instances that draw smaller than they are, by batch slot. */
interface ShrunkInstances { readonly shares: Float32Array; readonly spheres: Float32Array }

// Reused between batches: each cull pass fills it from the start.
let _visible = new Int32Array(1024);
let _depths = new Float64Array(1024);
/** The visible slots, grouped by level. */
let _grouped = new Int32Array(1024);
const _counts = new Int32Array(MAX_LEVELS);
/** Instances per selected level, before small groups join. */
const _chosen = new Int32Array(MAX_LEVELS);
/** Instances per selected level that nobody can see. */
const _covered = new Int32Array(MAX_LEVELS);
const _starts = new Int32Array(MAX_LEVELS);
const _drawn = new Uint8Array(MAX_LEVELS);
/** Metres by which a cell must be inside or outside before nobody looks at its
 * instances. It is more than rounding can make up. */
const MARGIN = 1e-3;
/** Sums of the visible sphere centres per level. */
const _sums = new Float64Array(MAX_LEVELS * 3);
const _range = new LevelRange();
const FULL_DETAIL: readonly ModelLevel[] = [{ error: 0, triangles: 0 }];

function scratch(count: number): void {
  if (_visible.length >= count) return;
  _visible = new Int32Array(count * 2);
  _depths = new Float64Array(count * 2);
  _grouped = new Int32Array(count * 2);
}

/** Where the list of each drawn level begins when they lie one after the other. */
function findStarts(used: number): void {
  _starts[0] = 0;
  for (let k = 1; k < used; k++) _starts[k] = _starts[k - 1] + _counts[k - 1];
}

/** Decide which level draws each selected one. Hidden instances count as well: what
 * others look like must not depend on them. */
function joinLevels(levels: readonly ModelLevel[], used: number, parts: number): void {
  _chosen.set(_counts);
  for (let k = 0; k < used; k++) _counts[k] += _covered[k];
  joinSmallLevels(_counts, _drawn, levels, used, parts);
  _counts.fill(0);
  for (let k = 0; k < used; k++) if (_chosen[k]) _counts[_drawn[k]] += _chosen[k];
}

/** Put the lists of the levels, which begin at every `length` of `_grouped`, one after
 * the other into `_visible`. */
function gather(length: number, used: number): void {
  findStarts(used);
  for (let k = 0; k < used; k++) {
    const to = _starts[_drawn[k]];
    _visible.set(_grouped.subarray(k * length, k * length + _chosen[k]), to);
    _starts[_drawn[k]] = to + _chosen[k];
  }
}

/** All instances of one model. Dense local slots hold every instance; removal
 * swaps in the last slot. `cull` copies the instances inside the view into the
 * draw buffers, so instances outside it cost no vertex work. Each of them draws at
 * the coarsest level whose deviation stays below the view's pixel limit. */
export class InstanceBatch implements CasterSource {
  private readonly keyList: string[] = [];
  private readonly slotMap = new Map<string, number>();
  readonly parts: readonly ModelPart[];
  private readonly ownedGeometry: boolean;
  private readonly parent: THREE.Group;
  readonly levels: readonly ModelLevel[];
  private shape: SolidShape | undefined;
  /** One visible set per detail level, created on first use. */
  private readonly sets: (LevelDraws | undefined)[];
  /** Draws the opaque parts together with those of other models. */
  readonly pool?: DrawPool;
  private readonly pooledParts: readonly ModelPart[] = [];
  private readonly ownParts: readonly ModelPart[];
  /** First slot of this batch in the pool, and its slots there. */
  firstSlot = 0;
  private poolSlots = 0;
  private renderOrder = 0;
  /** Level that each slot drew last. It only steadies the choice, so a stale value
   * is harmless: the limits hold for every start level. */
  private detail = new Uint8Array(0);
  /** Model-space bounding sphere over every part. */
  private readonly sphere = new THREE.Sphere();
  /** Half of the box around every part. */
  private readonly half: THREE.Vector3;
  /** Some part of the model hides what is behind it. */
  private readonly covers: boolean;
  /** One of the instances was hidden or is no longer. */
  sighted = false;
  /** How often the pool had shown everything again at the last cull. */
  private reveals = 0;
  /** Blended parts draw their instances from back to front. */
  private readonly sorted: boolean;

  matrices = new Float32Array(MIN_CAPACITY * 16);
  private colors = new Float32Array(MIN_CAPACITY * 3);
  /** World-space bounding sphere per slot: x, y, z, radius. */
  spheres = new Float32Array(MIN_CAPACITY * 4);
  /** The instances by place, when all parts are in the pool. Other parts need the
   * distance of each instance. */
  private readonly cells?: InstanceCells;
  /** Slots with a colour other than white. */
  private tinted = 0;

  private disposed = false;
  /** The visible set must be selected again. */
  private dirty = false;
  /** Slot contents moved, so buffered copies cannot be reused by slot number. */
  private contentsDirty = false;
  /** View version of the last cull. -1 until a view is known: every instance draws. */
  private viewVersion = -1;
  limits: DrawLimits = NO_LIMITS;
  /** Grows whenever an instance comes, goes, or changes. */
  revision = 0;
  /** How often an instance has moved. */
  moves = 0;
  /** Something of a batch in cells was on the screen after the last cull. */
  private shown = true;
  /** Size that each visible slot draws at, as a share. Undefined without a limit. */
  private shares?: Float32Array;

  constructor(parent: THREE.Group, root: THREE.Group, correction: 'none' | 'mesh-z-negate' = 'none', levels: readonly ModelLevel[] = FULL_DETAIL) {
    const { parts, owned } = modelParts(root, correction);
    if (!parts.length) throw new Error('GLB contains no static mesh');
    this.parts = parts;
    this.ownedGeometry = owned;
    // Models of the library stay, so their vertices can go to the pool.
    this.pool = owned ? undefined : poolOf(parent);
    if (this.pool) this.pooledParts = parts.filter(part => !part.material.transparent);
    this.ownParts = this.pool ? parts.filter(part => part.material.transparent) : parts;
    this.sorted = parts.some(part => part.material.transparent);
    if (this.pooledParts.length === parts.length) this.cells = new InstanceCells();
    const box = new THREE.Box3();
    for (const { geometry } of parts) {
      if (!geometry.boundingBox) geometry.computeBoundingBox();
      box.union(geometry.boundingBox!);
    }
    box.getBoundingSphere(this.sphere);
    this.half = box.getSize(new THREE.Vector3()).multiplyScalar(0.5);
    this.covers = this.pooledParts.some(({ material }) => isSolid(material));
    this.parent = parent;
    this.levels = levels.length ? levels : FULL_DETAIL;
    this.sets = this.levels.map(() => undefined);
    this.setFor(0);
    addCaster(parent, this);
  }

  /** What nobody can look through, at the coarsest level that is at most `error` metres
   * wrong. `holes`: also what has holes in its texture, such as leaves and wire. */
  solid(error: number, holes: boolean): SolidShape {
    if (this.shape) return this.shape;
    const level = Math.max(0, this.levels.filter(one => one.error <= error).length - 1);
    return this.shape = new SolidShape(this.parts
      .filter(({ material }) => !material.transparent && (holes || material.alphaTest === 0))
      .map(part => part.levels[level]));
  }

  get keys(): readonly string[] { return this.keyList; }
  get count(): number { return this.keyList.length; }
  /** Vertices of one instance in full detail. */
  get vertexCount(): number { return this.parts.reduce((sum, { geometry }) => sum + geometry.getAttribute('position').count, 0); }
  /** The meshes of every level in use, finest first. */
  get meshes(): readonly THREE.InstancedMesh[] { return this.sets.flatMap(set => set?.own?.meshes ?? []); }
  /** Instances the last cull selected. */
  get visibleCount(): number { return this.visibleCounts.reduce((sum, count) => sum + count, 0); }
  /** Instances the last cull selected per detail level. */
  get visibleCounts(): readonly number[] { return this.sets.map(set => (set?.own ?? set?.pooled)?.count ?? 0); }

  private setFor(level: number): LevelDraws {
    const known = this.sets[level];
    if (known) return known;
    let pooled: PooledSet | undefined;
    if (this.pooledParts.length) {
      pooled = new PooledSet();
      this.pool!.add(pooled, this.pooledParts, level, this.renderOrder);
    }
    // Coarse levels often use fewer materials, which leaves parts without triangles.
    const own = this.ownParts.map(part => ({ ...part, geometry: part.levels[level] })).filter(part => part.geometry.drawRange.count > 0);
    return this.sets[level] = { pooled, own: own.length || !pooled ? new VisibleSet(this.parent, own, this.renderOrder) : undefined };
  }

  private resize(capacity: number): void {
    const grow = (array: Float32Array<ArrayBuffer>, size: number): Float32Array<ArrayBuffer> => {
      const next = new Float32Array(capacity * size);
      next.set(array.subarray(0, Math.min(array.length, next.length)));
      return next;
    };
    this.matrices = grow(this.matrices, 16);
    this.colors = grow(this.colors, 3);
    this.spheres = grow(this.spheres, 4);
    if (this.poolSlots) this.takeSlots();
  }

  /** Move the instances to a part of the pool with room for all of them. */
  private takeSlots(): void {
    if (this.poolSlots) this.pool!.giveSlots(this.firstSlot, this.poolSlots);
    this.poolSlots = this.capacity;
    this.firstSlot = this.pool!.takeSlots(this.poolSlots, this);
    for (let slot = 0; slot < this.keyList.length; slot++) this.store(slot);
    this.dirty = true;
  }

  /** Something that has moved can move again, so it hides nothing from then on. */
  private store(slot: number, still = true): void {
    this.pool!.setSlot(this.firstSlot + slot, this.matrices, slot * 16, this.spheres, slot * 4, this.colors, slot * 3, this.half, this.covers && still ? PART.cover : PART.behind);
  }

  /** An instance leaves its place, and what is behind it may show. */
  private uncover(slot: number): void { if (this.poolSlots) this.pool!.uncover(this.firstSlot + slot); }

  private get capacity(): number { return this.matrices.length / 16; }

  /** Make room for `count` instances at once, so filling a new batch does not grow
   * it step by step. */
  reserve(count: number): void {
    let { capacity } = this;
    while (capacity < count) capacity *= 2;
    if (!this.disposed && capacity > this.capacity) this.resize(capacity);
  }

  private isTinted(slot: number): boolean {
    const { colors } = this;
    return colors[slot * 3] !== 1 || colors[slot * 3 + 1] !== 1 || colors[slot * 3 + 2] !== 1;
  }

  /** True when the slot already holds this matrix at buffer precision. */
  private stands(slot: number, { elements }: THREE.Matrix4): boolean {
    for (let k = 0; k < 16; k++) if (this.matrices[slot * 16 + k] !== Math.fround(elements[k])) return false;
    return true;
  }

  /** The same for the colour. */
  private wears(slot: number, color: THREE.Color): boolean {
    return this.colors[slot * 3] === Math.fround(color.r) && this.colors[slot * 3 + 1] === Math.fround(color.g) && this.colors[slot * 3 + 2] === Math.fround(color.b);
  }

  set(key: string, matrix: THREE.Matrix4, color: THREE.Color): void {
    if (this.disposed) return;
    let slot = this.slotMap.get(key);
    let still = true;
    if (slot === undefined) {
      slot = this.keyList.length;
      if (slot === this.capacity) this.resize(slot * 2);
      this.slotMap.set(key, slot);
      this.keyList.push(key);
    } else {
      const stands = this.stands(slot, matrix);
      if (stands && this.wears(slot, color)) return;
      if (!stands) {
        this.moves++;
        still = false;
        this.uncover(slot);
      }
      if (this.isTinted(slot)) this.tinted--;
      this.contentsDirty = true;
    }
    const { matrices } = this, { elements } = matrix, at = slot * 16;
    for (let k = 0; k < 16; k++) matrices[at + k] = elements[k];
    color.toArray(this.colors, slot * 3);
    if (this.isTinted(slot)) this.tinted++;
    _center.copy(this.sphere.center).applyMatrix4(matrix).toArray(this.spheres, slot * 4);
    this.spheres[slot * 4 + 3] = this.sphere.radius * matrix.getMaxScaleOnAxis();
    this.cells?.place(slot, this.spheres);
    if (this.poolSlots) this.store(slot, still);
    else if (this.pooledParts.length) this.takeSlots();
    this.revision++;
    this.dirty = true;
  }

  remove(key: string): void {
    if (this.disposed) return;
    const slot = this.slotMap.get(key);
    if (slot === undefined) return;
    if (this.isTinted(slot)) this.tinted--;
    this.uncover(slot);
    const last = this.keyList.length - 1;
    if (slot !== last) {
      const moved = this.keyList[last];
      this.keyList[slot] = moved;
      this.slotMap.set(moved, slot);
      this.matrices.copyWithin(slot * 16, last * 16, last * 16 + 16);
      this.detail[slot] = this.detail[last];
      this.colors.copyWithin(slot * 3, last * 3, last * 3 + 3);
      this.spheres.copyWithin(slot * 4, last * 4, last * 4 + 4);
      if (this.poolSlots) this.store(slot);
    }
    this.cells?.remove(slot);
    this.slotMap.delete(key);
    this.keyList.pop();
    this.revision++;
    this.dirty = this.contentsDirty = true;
    if (this.capacity > SHRINK_CAPACITY && this.keyList.length * 4 <= this.capacity) this.resize(Math.max(MIN_CAPACITY, this.keyList.length * 2));
  }

  /** Drop every instance at once. */
  clear(): void {
    if (this.disposed || this.keyList.length === 0) return;
    this.keyList.forEach((_, slot) => { this.uncover(slot); });
    this.slotMap.clear();
    this.cells?.clear();
    this.keyList.length = 0;
    this.tinted = 0;
    this.revision++;
    this.dirty = this.contentsDirty = true;
  }

  /** Take every instance off the screen until the next change. */
  hide(): void {
    this.clear();
    _counts.fill(0);
    this.publish(_visible);
  }

  /** Instances beyond these distances do not draw. */
  setLimits(limits: DrawLimits): void {
    if (limits.pixels === this.limits.pixels && limits.reach === this.limits.reach) return;
    this.limits = limits;
    this.revision++;
    this.dirty = true;
  }

  setRenderOrder(order: number): void {
    this.renderOrder = order;
    for (const set of this.sets) set?.own?.setRenderOrder(order);
  }

  /** Publish pending changes. Before the first `cull` every instance draws; after
   * it, the next `cull` selects the instances. */
  flush(): void {
    if (this.disposed || !this.dirty || this.viewVersion >= 0) return;
    const { length } = this.keyList;
    scratch(length);
    for (let slot = 0; slot < length; slot++) _visible[slot] = slot;
    _counts.fill(0);
    _counts[0] = length;
    this.publish(_visible);
  }

  /** Select the instances inside the view. Does nothing while neither the view nor
   * the instances changed. Returns true when the drawn set may have changed. */
  cull(view: CullView): boolean {
    const sight = this.poolSlots ? this.pool!.sight : undefined;
    if (this.disposed || (!this.dirty && this.viewVersion === view.version && !this.sighted && (!sight || sight.reveals === this.reveals))) return false;
    this.viewVersion = view.version;
    if (sight) this.reveals = sight.reveals;
    this.sighted = false;
    if (this.cells) return this.cullCells(this.cells, view);
    const { spheres } = this;
    const { planes, x: cx, y: cy, z: cz } = view;
    const { length } = this.keyList;
    scratch(length);
    if (this.detail.length < length) {
      const detail = new Uint8Array(this.capacity);
      detail.set(this.detail);
      this.detail = detail;
    }
    const { detail, levels, limits } = this;
    // The radius on the screen falls with the distance, so the end is a ratio of both.
    const end = limits.pixels > 0 && view.pixels > 0 ? view.pixels / limits.pixels : Infinity;
    const endSquared = end * end;
    const shrinkSquared = endSquared * (1 - SHRINK_SHARE) ** 2;
    const limited = end !== Infinity;
    if (limited && (this.shares?.length ?? 0) < length) this.shares = new Float32Array(this.capacity);
    if (!limited) this.shares = undefined;
    const { shares } = this;
    _range.update(levels, view.pixels, Math.max(view.detailLimit, limits.deviation), this.sphere.radius);
    const used = _range.count;
    // Blended instances are grouped after sorting. The others go straight to the list
    // of their level, one after the other in `_grouped`.
    const direct = used > 1 && !this.sorted;
    if (direct && _grouped.length < length * used) _grouped = new Int32Array(length * used * 2);
    const { firstSlot } = this;
    _counts.fill(0);
    _covered.fill(0);
    _sums.fill(0);
    let count = 0;
    for (let slot = 0; slot < length; slot++) {
      const at = slot * 4;
      const x = spheres[at];
      const y = spheres[at + 1];
      const z = spheres[at + 2];
      const outside = -spheres[at + 3];
      // The size on the screen rules out more than the planes do, and costs less.
      const depth = (x - cx) * (x - cx) + (y - cy) * (y - cy) + (z - cz) * (z - cz);
      const size = outside * outside;
      if (depth >= endSquared * size) continue;
      if (isOutside(planes, x, y, z, outside)) continue;
      if (limited) shares![slot] = depth <= shrinkSquared * size ? 1 : (1 - Math.sqrt(depth / size) / end) / SHRINK_SHARE;
      if (limits.reach !== Infinity && depth > (limits.reach - outside) ** 2) continue;
      if (this.sorted) _depths[slot] = depth;
      let level = 0;
      if (used > 1) level = detail[slot] = _range.pick(detail[slot], depth, size);
      if (sight?.hidden[firstSlot + slot]) { _covered[level]++; continue; }
      if (direct) _grouped[level * length + _counts[level]] = slot;
      else _visible[count] = slot;
      count++;
      _counts[level]++;
      _sums[level * 3] += x;
      _sums[level * 3 + 1] += y;
      _sums[level * 3 + 2] += z;
    }
    if (this.sorted && count > 1) _visible.subarray(0, count).sort((a, b) => _depths[b] - _depths[a]);
    if (_counts[0] === count) this.publish(direct ? _grouped : _visible);
    else {
      joinLevels(levels, used, this.pooledParts.length ? this.ownParts.length + this.pooledParts.length * POOLED_SHARE : this.parts.length);
      for (let k = 1; k < used; k++) {
        if (_drawn[k] === k || _chosen[k] === 0) continue;
        for (let axis = 0; axis < 3; axis++) _sums[_drawn[k] * 3 + axis] += _sums[k * 3 + axis];
      }
      if (direct) {
        gather(length, used);
        this.publish(_visible);
      } else {
        findStarts(used);
        for (let i = 0; i < count; i++) _grouped[_starts[_drawn[detail[_visible[i]]]]++] = _visible[i];
        this.publish(_grouped);
      }
    }
    for (let k = 0; k < used; k++) {
      const n = _counts[k];
      if (n > 0) this.sets[k]!.own?.setCenter(_sums[k * 3] / n, _sums[k * 3 + 1] / n, _sums[k * 3 + 2] / n);
    }
    return true;
  }

  /** The same as `cull`, for a batch in cells. It selects the same instances. */
  private cullCells(index: InstanceCells, view: CullView): boolean {
    const { spheres, levels, limits } = this;
    const { length } = this.keyList;
    const { planes, x: cx, y: cy, z: cz } = view;
    const limited = limits.pixels > 0 && view.pixels > 0;
    const end = limited ? view.pixels / limits.pixels : Infinity;
    const endSquared = end * end;
    const shrinkSquared = endSquared * (1 - SHRINK_SHARE) ** 2;
    index.measure(spheres);
    const { detail } = index;
    if (!limited) this.shares = undefined;
    else if ((this.shares?.length ?? 0) < length) {
      this.shares = new Float32Array(this.capacity);
      for (const cell of index.cells) cell.full = false;
    }
    const { shares } = this;
    _range.update(levels, view.pixels, Math.max(view.detailLimit, limits.deviation), this.sphere.radius);
    const used = _range.count;
    scratch(length);
    if (_grouped.length < length * used) _grouped = new Int32Array(length * used * 2);
    const { hidden } = this.pool!.sight, { firstSlot } = this;
    _counts.fill(0);
    _covered.fill(0);
    let count = 0;
    const { cells, bounds } = index;
    for (let c = 0, from = 0; c < cells.length; c++, from += CELL_BOUNDS) {
      const x = bounds[from], y = bounds[from + 1], z = bounds[from + 2];
      const reach = bounds[from + 3] + MARGIN, smallest = bounds[from + 4], largest = bounds[from + 5];
      const middle = Math.sqrt((x - cx) * (x - cx) + (y - cy) * (y - cy) + (z - cz) * (z - cz));
      const near = Math.max(0, middle - reach), far = middle + reach;
      if (near >= end * largest || near > limits.reach + largest || isOutside(planes, x, y, z, -reach - largest)) continue;
      const cell = cells[c], { slots } = cell;
      const whole = !isOutside(planes, x, y, z, reach - smallest) && far <= limits.reach + smallest && far * far <= shrinkSquared * smallest * smallest;
      const level = !whole ? -1 : used === 1 ? 0 : _range.common(near * near / (largest * largest), far * far / (smallest * smallest));
      if (level >= 0) {
        if (shares && !cell.full) for (let i = 0; i < cell.count; i++) shares[slots[i]] = 1;
        cell.full = true;
        cell.level = level;
        const start = level * length + _counts[level];
        let to = start;
        for (let i = 0; i < cell.count; i++) if (!hidden[firstSlot + slots[i]]) _grouped[to++] = slots[i];
        _counts[level] += to - start;
        _covered[level] += cell.count - (to - start);
        count += to - start;
        continue;
      }
      index.spread(cell);
      cell.full = false;
      for (let i = 0; i < cell.count; i++) {
        const slot = slots[i], at = slot * 4;
        const ix = spheres[at], iy = spheres[at + 1], iz = spheres[at + 2], outside = -spheres[at + 3];
        const depth = (ix - cx) * (ix - cx) + (iy - cy) * (iy - cy) + (iz - cz) * (iz - cz);
        const size = outside * outside;
        if (depth >= endSquared * size) continue;
        if (isOutside(planes, ix, iy, iz, outside)) continue;
        if (limits.reach !== Infinity && depth > (limits.reach - outside) ** 2) continue;
        if (shares) shares[slot] = depth <= shrinkSquared * size ? 1 : (1 - Math.sqrt(depth / size) / end) / SHRINK_SHARE;
        const own = used === 1 ? 0 : detail[slot] = _range.pick(detail[slot], depth, size);
        if (hidden[firstSlot + slot]) { _covered[own]++; continue; }
        _grouped[own * length + _counts[own]++] = slot;
        count++;
      }
    }
    // Many batches are far away as a whole.
    if (count === 0 && !this.shown) {
      this.dirty = this.contentsDirty = false;
      return false;
    }
    if (_counts[0] === count) this.publish(_grouped);
    else {
      joinLevels(levels, used, this.pooledParts.length * POOLED_SHARE);
      gather(length, used);
      this.publish(_visible);
    }
    this.shown = count > 0;
    return true;
  }

  /** Write the slots, grouped by level with `_counts` entries each. */
  private publish(slots: Int32Array): void {
    let start = 0;
    for (let level = 0; level < this.sets.length; level++) {
      const count = _counts[level];
      if (count === 0 && !this.sets[level]) continue;
      const { pooled, own } = this.setFor(level);
      const list = slots.subarray(start, start + count);
      pooled?.write(list, count, this.firstSlot, this.shares);
      // Levels share the instances, so each buffer only grows to what it draws.
      own?.reserve(this.sets.length === 1 ? this.capacity : Math.min(this.capacity, Math.max(own.capacity, 2 ** Math.ceil(Math.log2(Math.max(1, count))))));
      own?.write(list, count, this.matrices, this.colors, this.tinted > 0, !this.contentsDirty, this.shares && { shares: this.shares, spheres: this.spheres });
      start += count;
    }
    if (this.pooledParts.length) this.pool!.touch();
    this.dirty = this.contentsDirty = false;
  }

  dispose(): void {
    if (this.disposed) return;
    this.keyList.forEach((_, slot) => { this.uncover(slot); });
    this.disposed = true;
    removeCaster(this.parent, this);
    this.sets.forEach((set, level) => {
      set?.own?.dispose();
      if (set?.pooled) this.pool!.remove(set.pooled, this.pooledParts, level);
    });
    if (this.poolSlots) this.pool!.giveSlots(this.firstSlot, this.poolSlots);
    if (this.ownedGeometry) for (const { levels } of this.parts) for (const geometry of levels) geometry.dispose();
    this.keyList.length = 0;
    this.slotMap.clear();
  }
}
