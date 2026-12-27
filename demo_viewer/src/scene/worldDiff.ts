import * as THREE from 'three';
import { endpointRun } from '../replay/pose.ts';
import type { AdvanceDelta, EntityState, PoseEndpoint, Snapshot, Vec3 } from '../replay/types.ts';
import { isKnownVec3, sameValue } from '../utils.ts';
import { resolvePoseOf, seatOf } from './poses.ts';
import type { Pose, PoseResolver } from './poses.ts';

export const EMPTY: Snapshot = { tMs: 0, afterSeq: -1, entities: [], endpoints: [], chat: [], activity: [], signals: [] };

/** Largest share of changed rows that a snapshot applies as a delta. */
const MAX_DELTA_SHARE = 0.5;

const _run = new THREE.Vector3();

/** Poses by entity. */
export type Poses = Pick<ReadonlyMap<string, Pose>, 'get' | 'has'>;

/** Rows the diff changed, plus the connection topology the caller must relay. */
export interface WorldDelta {
  removed: string[];
  ioChanged: EntityState[];
  topology: boolean;
  promoted: boolean;
  recompute: ReadonlySet<string>;
}

/** Snapshot and delta reconciliation with the pose and parent caches. It owns
 * row state only; the caller renders every row the diff reports as invalid. */
export class WorldDiff {
  private snapshotValue: Omit<Snapshot, 'entities'> = EMPTY;
  /** Movements that are not drawn to their end yet, the oldest first. */
  private readonly moves = new Map<string, PoseEndpoint[]>();
  /** Tells the places, in the axes of the game, that have to move in every picture. */
  nearby?: (place: Vec3) => boolean;
  /** The movement that each entity shows at `poseMs`. */
  private readonly endpointMap = new Map<string, PoseEndpoint>();
  private smooth = true;
  /** Undefined for a pose that has to be worked out again. A map of this size does not
   * reuse the place of a deleted entry, so each deletion makes the search for the same
   * key a little longer, until the map grows. */
  private readonly poseCache = new Map<string, Pose | undefined>();
  private readonly failedCache = new Set<string>();
  private readonly transientVisiting = new Set<string>();
  /** Rows that the next change looks at again although nothing is new about them. */
  private readonly stirred = new Set<string>();
  private readonly childrenIndex = new Map<string, Set<string>>();
  /** Players by what they sit on. A vehicle carries them without being their parent. */
  private readonly riders = new Map<string, Set<string>>();
  private readonly resolver: PoseResolver<Pose>;
  private readonly isExcluded: (row: EntityState) => boolean;

  constructor(
    warn: (code: string, entity: string, message: string) => void,
    isExcluded: (row: EntityState) => boolean,
    socketOf?: PoseResolver<Pose>['socketOf'],
    seat?: PoseResolver<Pose>['seatOf'],
  ) {
    this.resolver = { rows: new Map(), endpoints: this.endpointMap, tMs: 0, result: this.poseCache, failed: this.failedCache, visiting: this.transientVisiting, warn, ...(socketOf && { socketOf }), ...(seat && { seatOf: seat }) };
    this.isExcluded = isExcluded;
  }

  private get rowMap(): Map<string, EntityState> { return this.resolver.rows; }
  private set rowMap(rows: Map<string, EntityState>) { this.resolver.rows = rows; }

  /** Time of the drawn poses. Playback keeps it a little behind the rows, so
   * that the end of every drawn movement is known. */
  get poseMs(): number { return this.resolver.tMs; }
  private set poseMs(tMs: number) { this.resolver.tMs = tMs; }

  get rows(): Map<string, EntityState> { return this.rowMap; }

  get snapshot(): Omit<Snapshot, 'entities'> { return this.snapshotValue; }

  /** The poses of all rows. */
  readonly poses: Poses = { get: key => this.pose(key), has: key => this.pose(key) !== undefined };

  row(key: string): EntityState | undefined { return this.rowMap.get(key); }

  has(key: string): boolean { return this.rowMap.has(key); }

  pose(key: string): Pose | undefined { return resolvePoseOf(key, 0, this.resolver); }

  /** How a player goes over what it stands on, in renderer space and metres per second,
   * or null when only the drawn places tell it. */
  run(key: string): Vec3 | null {
    const move = this.endpointMap.get(key), run = move && endpointRun(move, this.poseMs);
    if (!run) return null;
    const parent = this.pose(key)?.composed && this.rowMap.get(key)?.components.parent?.entity;
    const host = parent ? this.pose(parent) : undefined;
    const [x, y, z] = host ? _run.fromArray(run).transformDirection(host.matrix).multiplyScalar(Math.hypot(...run)).toArray() : run;
    return [-x, y, z];
  }

  /** Look at a row, and at whatever hangs on it, again with the next change. */
  stir(key: string): void { this.stirred.add(key); }

  /** Entities whose parent is `key`. */
  children(key: string): Iterable<string> { return this.childrenIndex.get(key) ?? []; }

  /** The delta that leads to `snapshot`, or null when most rows differ and a
   * full pass is cheaper. */
  deltaTo(snapshot: Snapshot): AdvanceDelta | null {
    const limit = snapshot.entities.length * MAX_DELTA_SHARE;
    const changed: EntityState[] = [];
    const keys = new Set<string>();
    for (const row of snapshot.entities) {
      keys.add(row.entity);
      if (sameValue(this.rowMap.get(row.entity), row)) continue;
      changed.push(row);
      if (changed.length > limit) return null;
    }
    const removed: string[] = [];
    for (const key of this.rowMap.keys()) if (!keys.has(key)) removed.push(key);
    return { tMs: snapshot.tMs, afterSeq: snapshot.afterSeq, changed, removed, chat: snapshot.chat, endpoints: snapshot.endpoints, activity: snapshot.activity, signals: snapshot.signals };
  }

  /** Put the rows in the order of `rows`, which lists the same keys. Returns true
   * when the order changed. */
  reorder(rows: readonly EntityState[]): boolean {
    let index = 0;
    let same = true;
    for (const key of this.rowMap.keys()) if (rows[index++]?.entity !== key) { same = false; break; }
    if (same) return false;
    const { rowMap } = this;
    this.rowMap = new Map(rows.map(row => [row.entity, rowMap.get(row.entity) ?? row]));
    return true;
  }

  /** Replace every cache and resolve all poses. Returns the new rows in order. */
  reset(snapshot: Snapshot): readonly EntityState[] {
    this.snapshotValue = snapshot;
    this.stirred.clear();
    const rows = this.rowMap = new Map<string, EntityState>();
    for (const row of snapshot.entities) rows.set(row.entity, row);
    this.poseMs = snapshot.tMs;
    this.moves.clear();
    this.endpointMap.clear();
    this.addMoves(snapshot.endpoints);
    this.chooseMoves(new Set());
    this.poseCache.clear();
    this.failedCache.clear();
    this.transientVisiting.clear();
    this.childrenIndex.clear();
    this.riders.clear();
    for (const row of snapshot.entities) {
      const parent = row.components.parent?.entity;
      if (parent) this.linkChild(parent, row.entity);
      this.linkChild(seatOf(row), row.entity, this.riders);
    }
    for (const row of snapshot.entities) this.pose(row.entity);
    return snapshot.entities;
  }

  /** Apply one delta, rebuild the affected pose caches, and report the rows to
   * recompute. `prepare` runs after the rows change but before pose resolution,
   * so the caller can drop the caches and visuals that the old poses fed.
   * `poseMs` is the time of the drawn poses, not later than the delta. With `rest`,
   * things that are far away stay where they are until their next movement. */
  apply(delta: AdvanceDelta, prepare?: (state: WorldDelta) => void, poseMs = delta.tMs, rest = false): WorldDelta {
    const invalid = new Set(this.stirred);
    this.stirred.clear();
    const removed = this.removeRows(delta.removed, invalid);
    const { ioChanged, topology, promoted } = this.changeRows(delta.changed, invalid);
    this.snapshotValue = { tMs: delta.tMs, afterSeq: delta.afterSeq, chat: delta.chat, endpoints: delta.endpoints, activity: delta.activity, signals: delta.signals };
    this.poseMs = poseMs;
    this.addMoves(delta.endpoints);
    this.chooseMoves(invalid, rest);
    const recompute = this.dependantsOf(invalid);
    const state: WorldDelta = { removed, ioChanged, topology, promoted, recompute };
    this.evict(recompute);
    prepare?.(state);
    this.transientVisiting.clear();
    // Whatever players carry moves with them and is seldom asked for, so the pose of a
    // row without a visual waits until then.
    for (const key of recompute) {
      const row = this.rowMap.get(key);
      if (row && !this.isExcluded(row)) this.pose(key);
    }
    return state;
  }

  clear(): void {
    this.snapshotValue = EMPTY;
    this.rowMap = new Map();
    this.moves.clear();
    this.endpointMap.clear();
    this.poseCache.clear();
    this.failedCache.clear();
    this.transientVisiting.clear();
    this.childrenIndex.clear();
    this.riders.clear();
  }

  /** Drop removed rows and every cache entry they own. */
  private removeRows(keys: readonly string[], invalid: Set<string>): string[] {
    const removed: string[] = [];
    for (const key of keys) {
      const row = this.rowMap.get(key);
      if (row) {
        this.unlinkParent(key, row.components.parent?.entity ?? null);
        this.unlinkParent(key, seatOf(row), this.riders);
      }
      for (const child of this.childrenIndex.get(key) ?? []) invalid.add(child);
      for (const rider of this.riders.get(key) ?? []) invalid.add(rider);
      // Keep a non-empty child set: a later row with the same key is the parent
      // again, and its children must move with it.
      if (this.childrenIndex.get(key)?.size === 0) this.childrenIndex.delete(key);
      this.rowMap.delete(key);
      this.moves.delete(key);
      this.endpointMap.delete(key);
      this.poseCache.delete(key);
      this.failedCache.delete(key);
      invalid.add(key);
      removed.push(key);
    }
    return removed;
  }

  /** Apply changed rows to the row map and parent links. `ioChanged` lists rows
   * whose IO slots changed, `topology` is true when any did, and `promoted` is
   * true when an excluded row became a visual. */
  private changeRows(rows: readonly EntityState[], invalid: Set<string>): { ioChanged: EntityState[]; topology: boolean; promoted: boolean } {
    const ioChanged: EntityState[] = [];
    let topology = false, promoted = false;
    for (const row of rows) {
      const old = this.rowMap.get(row.entity);
      if (old?.components.parent?.entity !== row.components.parent?.entity) {
        this.unlinkParent(row.entity, old?.components.parent?.entity ?? null);
        // The old movement is in the space of the old parent.
        this.dropMoves(row.entity);
      }
      this.rowMap.set(row.entity, row);
      this.linkChild(row.components.parent?.entity ?? null, row.entity);
      if (old) this.unlinkParent(row.entity, seatOf(old), this.riders);
      this.linkChild(seatOf(row), row.entity, this.riders);
      if (!sameValue(old?.components.io, row.components.io)) { ioChanged.push(row); topology = true; }
      if (old && !this.isExcluded(row) && this.isExcluded(old)) promoted = true;
      invalid.add(row.entity);
    }
    return { ioChanged, topology, promoted };
  }

  /** Forget the movements of one entity, or of all. Their poses are resolved
   * again by the next change. */
  dropMoves(key?: string): void {
    if (key === undefined) for (const list of this.moves.values()) list.length = 0;
    else this.moves.get(key)?.splice(0);
  }

  /** Returns true when the setting changed; the caller then applies a delta. */
  setSmooth(enable: boolean): boolean {
    if (this.smooth === enable) return false;
    this.smooth = enable;
    if (!enable) this.dropMoves();
    return true;
  }

  get moving(): boolean { return this.moves.size > 0; }

  /** Add the movements that are not known yet. */
  private addMoves(endpoints: readonly PoseEndpoint[]): void {
    if (!this.smooth) return;
    for (const endpoint of endpoints) {
      if (endpoint.toMs < this.poseMs) continue;
      const list = this.moves.get(endpoint.entity);
      if (!list) this.moves.set(endpoint.entity, [endpoint]);
      else if (list.at(-1)?.toMs !== endpoint.toMs) list.push(endpoint);
    }
  }

  /** Select the movement at `poseMs` for every entity. Moving entities, and those
   * that just arrived, are invalid. */
  private chooseMoves(invalid: Set<string>, rest = false): void {
    for (const [key, list] of this.moves) {
      let passed = 0;
      while (passed < list.length && list[passed].toMs < this.poseMs) passed++;
      if (passed) list.splice(0, passed);
      else if (rest && this.mayRest(key, list[0])) continue;
      invalid.add(key);
      const endpoint = list.at(0);
      if (endpoint) this.endpointMap.set(key, endpoint);
      else {
        this.moves.delete(key);
        this.endpointMap.delete(key);
      }
    }
  }

  /** Whether a movement that goes on is too far away to show in each picture. */
  private mayRest(key: string, move: PoseEndpoint): boolean {
    const place = move.to.position;
    // Other places are in the space of a parent.
    if (!this.nearby || !isKnownVec3(place) || this.rowMap.get(key)?.components.parent?.entity) return false;
    return !this.nearby(place);
  }

  /** The invalid keys plus every entity that reads them through parent links or sits on
   * them. */
  private dependantsOf(invalid: ReadonlySet<string>): Set<string> {
    const recompute = new Set<string>();
    const queue = [...invalid];
    while (queue.length) {
      const key = queue.pop();
      if (key === undefined || recompute.has(key)) continue;
      recompute.add(key);
      for (const child of this.childrenIndex.get(key) ?? []) if (!recompute.has(child)) queue.push(child);
      for (const rider of this.riders.get(key) ?? []) if (!recompute.has(rider)) queue.push(rider);
    }
    return recompute;
  }

  /** Evict affected poses first so recomputed parents never reuse stale matrices. */
  private evict(recompute: ReadonlySet<string>): void {
    for (const key of recompute) {
      if (!this.rowMap.has(key)) continue;
      if (this.poseCache.has(key)) this.poseCache.set(key, undefined);
      this.failedCache.delete(key);
    }
  }

  private linkChild(parentKey: string | null, childKey: string, index = this.childrenIndex): void {
    if (!parentKey) return;
    let siblings = index.get(parentKey);
    if (!siblings) { siblings = new Set(); index.set(parentKey, siblings); }
    siblings.add(childKey);
  }

  private unlinkParent(childKey: string, parentKey: string | null, index = this.childrenIndex): void {
    if (!parentKey) return;
    const siblings = index.get(parentKey);
    if (!siblings) return;
    siblings.delete(childKey);
    // Drop the empty set so long replays do not accumulate dead keys.
    if (siblings.size === 0) index.delete(parentKey);
  }
}
