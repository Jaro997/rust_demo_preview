import * as THREE from 'three';
import { resolveAsset } from './assets.ts';
import type { AssetCatalog, AssetHandle } from './assets.ts';
import type { VisibilityToggles } from './prefabs.ts';
import type { RenderCategory } from '../viewTypes.ts';
import { VisibilityController } from './visibility.ts';
import type { AdvanceDelta, EntityState, Snapshot, Vec3 } from '../replay/types.ts';
import { isKnownVec3 } from '../utils.ts';
import { ModelBatches, type AssetProvider, type Desired } from './modelBatches.ts';
import { SolidGrid } from './solids/solidGrid.ts';
import type { SolidShape } from './solids/solidShape.ts';
import { LabelRows } from './labelRows.ts';
import { ConnectionLayer } from './connectionLayer.ts';
import { WorldDiff } from './worldDiff.ts';
import type { CullView } from './cullView.ts';
import { Footprints } from './world/grassMask.ts';
import { mirror, rendererMatrix, type Pose, type Seat } from './poses.ts';
import type { ConnectionGeometry, ConnectionVisual } from './connections.ts';
import { buildEntityVisual, LOADING, REFERENCE, type EntityVisual, type VisualContext, type VisualResult } from './entityVisual.ts';
import { Doors } from './doors.ts';
import { PLAYER } from './players/motion.ts';
import { LOAD_PRIORITY } from './loadQueue.ts';
import { SceneWarnings, type SceneWarning } from './sceneWarnings.ts';

export type { EntityVisual } from './entityVisual.ts';
export type { SceneWarning } from './sceneWarnings.ts';

/** Milliseconds between two pictures in which things far away move. */
const FAR_REST = 14;
/** Eye height above the feet, standing and crouched, in metres. */
const EYE_HEIGHT = 1.5, EYE_HEIGHT_DUCKED = 0.95;
/** Walls that players place around a base. The game does not count them as parts of it. */
const OUTER_WALL = /\/(wall|gates)\.external\.high|\/icewalls\//;
/** These doors are fences: one looks through them. */
const FENCE = /fence|cell/;
/** Metres around its place in which a part of a base lies, and an outer wall. */
const PART_REACH = 3.5, OUTER_REACH = 7;
/** Side of a cell in which parts of bases are looked up, in metres. */
const SOLID_CELL = 8;
/** Bit of an open door in the recorded flags. */
const FLAG_OPEN = 8;
/** Combat state of a dead player. */
const DEAD = 1;
/** Bit of a crouched player in the recorded model state. */
const FLAG_DUCKED = 1;
/** A body this close to the eyes of the player view fills the whole picture. The
 * larger value shows it again, so a body at the limit does not flicker. */
const CROWD_HIDE = 0.7, CROWD_SHOW = 0.9;
/** Height above the feet up to which a body can surround the eyes. */
const CROWD_HEIGHT = 2;
/** Pick volume of a player: a vertical capsule from the feet to the head. */
const PICK_RADIUS = 0.35, PICK_LOW = 0.35, PICK_HIGH = 1.5;

/** Where a player stands and looks, in renderer space. */
export interface PlayerView {
  feet: Vec3;
  eye: Vec3;
  /** Unit view direction, or null when the recording does not hold it. */
  direction: Vec3 | null;
  /** Metres per second over what the player stands on, or null when only the way tells it. */
  run: Vec3 | null;
}

/** How an entity looks, and the row and pose that it looks so for. */
interface SteadyLook { readonly row: EntityState; readonly pose?: Pose; readonly result: VisualResult | null }

const _scratchV = new THREE.Vector3();
const _scratchD = new THREE.Vector3();
const _pickLow = new THREE.Vector3();
const _pickHigh = new THREE.Vector3();
const _pickOnRay = new THREE.Vector3();

// Renders the current snapshot by diffing it against the last applied state.
export class WorldObjects {
  private readonly parent: THREE.Group;
  private readonly catalog: AssetCatalog;
  private readonly assets: AssetProvider;
  private readonly batches: ModelBatches;
  /** Render keys currently placed in batches, with the model each one uses. */
  private readonly desired = new Map<string, Desired>();
  private readonly diff: WorldDiff;
  /** When everything moved last. */
  private movedAll = -Infinity;
  private readonly doors: Doors;
  /** Models that doors need as soon as somebody opens them. */
  private readonly kept: AssetHandle[] = [];
  private readonly connections: ConnectionLayer;
  /** What stops a look, once somebody has asked for it. */
  private solidGrid?: SolidGrid;
  /** Metres around its place that each prefab blocks. Zero for what does not stop a look. */
  private readonly reaches = new Map<number, number>();

  private visualMap = new Map<string, EntityVisual>();
  /** `visualMap` has another order than the rows. */
  private disordered = false;
  /** The player visuals of `visualMap`, so labels do not scan every building. */
  private readonly playerVisuals = new Map<string, EntityVisual>();
  /** Renderer-space body matrix per placed visual; IO lines end here. */
  private readonly renderMatrices = new Map<string, THREE.Matrix4>();

  /** Where foundations stand. */
  readonly footprints = new Footprints();

  private entityCache: EntityVisual[] | null = null;
  private labels: LabelRows | null = null;
  /** Render keys each row wants, hidden or not, so a restore needs no recompute. */
  private desiredByEntity = new Map<string, Map<string, Desired>>();
  private readonly warningStore = new SceneWarnings();
  /** What the last look at each moving entity found. While only its pose changes, it
   * looks the same in another place. */
  private readonly steady = new Map<string, SteadyLook>();

  private selected: string | null = null;
  /** Player whose eyes the camera uses. The own body would block the view. */
  private concealed: string | null = null;
  /** Bodies that surround the eyes of the player view. Their names stay. */
  private crowd: ReadonlySet<string> = new Set();
  private readonly visibility: VisibilityController;
  /** Players whose real figure is on the screen. */
  private figures: ReadonlySet<string> = new Set();
  private playerOverlay = false;
  private clanColors = true;
  private disposed = false;
  private settling = false;
  /** Something changed that no step of the replay caused, so the picture is old. */
  onSettled?: () => void;
  private readonly visualContext: VisualContext;

  get entities(): EntityVisual[] { return this.entityCache ??= [...this.inOrder().values()]; }

  /** Every visual as a label candidate. Kept up to date until `dropLabelRows`. */
  get labelRows(): LabelRows {
    if (this.labels?.sparse) this.labels = null;
    return this.labels ??= new LabelRows().fill(this.inOrder().values()).track();
  }

  dropLabelRows(): void { this.labels = null; }

  /** Live player visuals. */
  get players(): Iterable<EntityVisual> { return this.playerVisuals.values(); }

  /** Select the instances that draw in this view. Returns true when any changed. */
  cull(view: CullView): boolean { return this.batches.cull(view); }

  /** Current row lookup. The map is owned by the world and changes on deltas. */
  row(entity: string): EntityState | undefined { return this.diff.row(entity); }

  /** Lowercase path of a prefab, or null for one that the game does not have. */
  prefabPath(id: number): string | null { return this.catalog.prefabs[id]?.path ?? null; }

  /** The state of every entity. */
  get rows(): Iterable<EntityState> { return this.diff.rows.values(); }

  /** Place of an entity in the axes of the game, as it is drawn now. */
  nativePose(entity: string): THREE.Matrix4 | undefined { return this.diff.pose(entity)?.matrix; }

  /** Entities that stand on or hang from this one. */
  childrenOf(entity: string): Iterable<string> { return this.diff.children(entity); }

  /** True when the active hide toggles cover the row. Labels use the same state
   * as the batches, so the two cannot disagree. */
  isHidden(prefabId: number | null | undefined, category: RenderCategory): boolean {
    return this.visibility.isHidden(prefabId, category);
  }

  /** Test and diagnostics surface; production reads the warnings and visuals. */
  get diagnostics(): {
    readonly connections: readonly ConnectionVisual[];
    readonly connectionGeometry: ReadonlyMap<string, ConnectionGeometry>;
    readonly usage: { models: number; encodedBytes: number; decodedBytes: number; batches: number; instances: number; pendingModels: number };
  } {
    return { connections: this.connections.connections, connectionGeometry: this.connections.geometry, usage: this.usage };
  }

  getVisual(key: string): EntityVisual | undefined { return this.visualMap.get(key); }

  /** Where an entity is drawn, or null. */
  matrixOf(key: string): THREE.Matrix4 | null { return this.renderMatrices.get(key) ?? null; }

  /** Position, eyes, and view direction of a placed player. */
  playerView(key: string): PlayerView | null {
    const feet = this.playerVisuals.get(key)?.position;
    const matrix = this.renderMatrices.get(key);
    if (!feet || !matrix) return null;
    const direction = this.directionOf(key, matrix)?.toArray() ?? null;
    return { feet: [...feet], eye: this.eyeOf(key, feet), direction, run: this.runOf(key) };
  }

  private eyeOf(key: string, feet: Readonly<Vec3>): Vec3 {
    const eyes = this.diff.pose(key)?.seat?.eyes?.elements;
    if (eyes) return [-eyes[12], eyes[13], eyes[14]];
    const ducked = ((this.diff.row(key)?.components.modelState?.flags ?? 0) & FLAG_DUCKED) !== 0;
    return [feet[0], feet[1] + (ducked ? EYE_HEIGHT_DUCKED : EYE_HEIGHT), feet[2]];
  }

  /** The eyes of a player, and the unit vector along which he looks, without the kicks of
   * his gun. False for one who does not look, and for one whose body does not show. */
  lookOf(key: string, eye: THREE.Vector3, way: THREE.Vector3): boolean {
    const feet = this.playerVisuals.get(key)?.position, matrix = this.renderMatrices.get(key), row = this.diff.row(key);
    if (!feet || !matrix || !row || this.playerHidden(key)) return false;
    const { flags, combat } = row.components;
    if (combat?.state === DEAD || ((flags?.player ?? 0) & PLAYER.sleeping) !== 0) return false;
    const aim = this.diff.pose(key)?.aim, direction = aim ? _scratchD.copy(aim).transformDirection(matrix) : this.directionOf(key, matrix);
    if (!direction) return false;
    way.copy(direction);
    eye.fromArray(this.eyeOf(key, feet));
    return true;
  }

  /** Where a player looks, or null when nobody knows. The body turns with the view and
   * moves smoothly; the recorded look vector of other players is often old. */
  private directionOf(key: string, matrix: THREE.Matrix4): THREE.Vector3 | null {
    if (this.diff.pose(key)?.rotationKnown) return _scratchD.setFromMatrixColumn(matrix, 2).normalize();
    const lookDir = this.diff.row(key)?.components.modelState?.lookDir;
    if (!isKnownVec3(lookDir)) return null;
    _scratchD.set(-lookDir[0], lookDir[1], lookDir[2]);
    return _scratchD.lengthSq() > 0 ? _scratchD.normalize() : null;
  }

  runOf(key: string): Vec3 | null { return this.diff.run(key); }

  /** The player under a ray. `slack` is the allowed miss as a share of the distance,
   * so a far player is as easy to hit as a near one. An exact hit wins. `except` does not
   * count. */
  pickPlayer(ray: THREE.Ray, slack: number, except: string | null = null): string | null {
    let best: string | null = null;
    let bestMiss = Infinity;
    let bestDistance = Infinity;
    for (const [key, view] of this.playerVisuals) {
      if (key === except || !view.position || !view.rendered || this.bodyHidden(key) || this.isHidden(view.prefabId, view.category)) continue;
      const [x, y, z] = view.position;
      _pickLow.set(x, y + PICK_LOW, z);
      _pickHigh.set(x, y + PICK_HIGH, z);
      const gap = Math.sqrt(ray.distanceSqToSegment(_pickLow, _pickHigh, _pickOnRay));
      const distance = _pickOnRay.distanceTo(ray.origin);
      const miss = Math.max(0, gap - PICK_RADIUS) / Math.max(distance, 1e-3);
      if (miss > slack) continue;
      if (miss < bestMiss || (miss === bestMiss && distance < bestDistance)) {
        best = key;
        bestMiss = miss;
        bestDistance = distance;
      }
    }
    return best;
  }

  /** Walls, floors, roofs, and closed doors, by their place. It is made when somebody asks
   * for it, and kept up to date from then on. */
  get solids(): SolidGrid {
    if (!this.solidGrid) {
      this.solidGrid = new SolidGrid(SOLID_CELL);
      for (const [key, wanted] of this.desiredByEntity) this.putSolid(key, wanted);
    }
    return this.solidGrid;
  }

  private putSolid(key: string, wanted: ReadonlyMap<string, Desired> | null): void {
    const view = this.visualMap.get(key), reach = view ? this.reachOf(view.prefabId) : 0;
    if (!this.solidGrid || !view || reach === 0) return;
    // A door has no body while it swings.
    const body = wanted?.get(`${view.renderKey}/body`);
    if (!body) { this.solidGrid.remove(key); return; }
    const { matrix, model } = body;
    const shape = (): SolidShape | undefined => this.isHidden(view.prefabId, view.category) || this.isOpen(key) ? undefined : this.batches.solid(model);
    this.solidGrid.put(key, { matrix, shape }, _scratchD.setFromMatrixPosition(matrix), reach);
  }

  private reachOf(prefabId: number | null): number {
    if (prefabId === null) return 0;
    const known = this.reaches.get(prefabId);
    if (known !== undefined) return known;
    const prefab = this.catalog.prefabs[prefabId];
    const reach = !prefab ? 0 : OUTER_WALL.test(prefab.path) ? OUTER_REACH : prefab.category === 'building' || (prefab.kind === 'door' && !FENCE.test(prefab.name)) ? PART_REACH : 0;
    this.reaches.set(prefabId, reach);
    return reach;
  }

  private isOpen(key: string): boolean { return ((this.diff.row(key)?.components.flags?.entity ?? 0) & FLAG_OPEN) !== 0; }

  get warnings(): SceneWarning[] { return this.warningStore.build(this.connections.connections, this.connections.geometry); }

  /** `note` gives a text that follows the name of an entity. */
  constructor(parent: THREE.Group, catalog: AssetCatalog, assets: AssetProvider, note?: (entity: string) => string) {
    this.parent = parent;
    this.catalog = catalog;
    this.assets = assets;
    this.visibility = new VisibilityController(catalog);
    this.diff = new WorldDiff(
      (code, entity, message) => this.poseWarn(code, entity, message),
      row => this.isExcluded(row),
      (row, host) => this.socketOf(row, host),
      (player, seat) => this.seatOf(player, seat),
    );
    this.doors = new Doors({
      keep: async model => {
        const handle = await assets.acquire(model, LOAD_PRIORITY.ahead);
        if (this.disposed) handle.release();
        else this.kept.push(handle);
      },
      motion: path => assets.motion?.(path),
      localName: model => assets.localName?.(model),
    }, entity => { this.stir(entity); }, () => { this.settle(); });
    this.batches = new ModelBatches(parent, assets, (model, renderKeys) => this.modelSettled(model, renderKeys));
    this.connections = new ConnectionLayer(parent);
    this.connections.setEnabled(false);
    this.visualContext = {
      catalog,
      rows: this.diff.rows,
      clanColors: this.clanColors,
      selected: this.selected,
      poseOf: key => this.diff.pose(key),
      modelReady: model => this.batches.isReady(model),
      modelError: model => this.batches.loadError(model),
      skinMissing: model => this.batches.skinMissing(model),
      modelBounds: model => this.batches.bounds(model),
      warn: (code, entity, message) => this.poseWarn(code, entity, message),
      door: (entity, model, flags) => this.doors.look(entity, model, flags),
      lock: (model, flags) => this.doors.lock(model, flags),
      ...(note && { note }),
    };
  }

  /** Look at an entity anew although neither its row nor its pose has changed. */
  private stir(entity: string): void {
    this.steady.delete(entity);
    this.diff.stir(entity);
  }

  /** Draw what has been stirred without a step of the replay. Several files often come
   * at once. */
  private settle(): void {
    if (this.settling) return;
    this.settling = true;
    queueMicrotask(() => {
      this.settling = false;
      if (this.disposed) return;
      this.applyDelta({ ...this.diff.snapshot, changed: [], removed: [] }, this.diff.poseMs);
      this.onSettled?.();
    });
  }

  /** Place of the bone that an entity hangs on, in the frame of its host. */
  private socketOf(row: EntityState, host: EntityState): THREE.Matrix4 | undefined {
    const { components } = host, id = components.network.prefabId, bone = row.components.parent?.bone;
    // Whatever players hold hangs on their skeleton.
    if (id === null || !bone || components.player || this.isExcluded(row)) return undefined;
    const binding = resolveAsset(this.catalog, id, components.building?.grade ?? null, components.skin?.id ?? '0');
    if (!binding) return undefined;
    const place = this.doors.socket(row.entity, host.entity, binding.model, this.catalog.prefabs[id]?.kind === 'door', components.flags?.entity ?? 0, bone);
    return place && mirror(place);
  }

  private seatOf(player: EntityState, seat: EntityState): Seat | undefined {
    const id = seat.components.network.prefabId, path = id === null ? null : this.prefabPath(id);
    const place = path === null ? undefined : this.doors.seat(player.entity, path.replace(/\.prefab$/, ''));
    return place && { at: mirror(place.at), eyes: place.eyes && mirror(place.eyes) };
  }

  setSelection(entity: string | null): void {
    const previous = this.selected;
    if (entity === previous || this.disposed) return;
    this.selected = entity;
    this.visualContext.selected = entity;
    const keys = new Set<string>();
    if (previous) keys.add(previous);
    if (entity) keys.add(entity);
    this.refreshEntities(keys);
  }

  /** Hide one player, or show the hidden one again with null. */
  setConcealed(entity: string | null): void {
    const previous = this.concealed;
    if (entity === previous || this.disposed) return;
    this.concealed = entity;
    if (entity) this.hideEntityDesired(entity);
    this.refreshEntities([previous, entity].filter(key => key !== null));
  }

  /** Every player in the world. */
  get playerKeys(): Iterable<string> { return this.playerVisuals.keys(); }

  /** Feet of a player in renderer space, for reading only. */
  playerFeet(key: string): Readonly<Vec3> | null { return this.playerVisuals.get(key)?.position ?? null; }

  /** The seat of a player, or undefined when nobody knows it. */
  seatPlace(key: string): THREE.Matrix4 | undefined {
    const at = this.diff.pose(key)?.seat?.at;
    return at && rendererMatrix(at);
  }

  /** Place of a drawn entity. */
  placeOf(key: string): THREE.Matrix4 | undefined { return this.renderMatrices.get(key); }

  /** True when neither a figure nor a plain body may show. */
  playerHidden(key: string): boolean {
    const view = this.playerVisuals.get(key);
    return !view || this.bodyHidden(key) || this.isHidden(view.prefabId, view.category);
  }

  /** Leave out the plain bodies of these players. */
  setFigures(entities: ReadonlySet<string>): void {
    const before = this.figures;
    if (this.disposed) return;
    const added = [...entities].filter(key => !before.has(key));
    const changed = [...added, ...[...before].filter(key => !entities.has(key))];
    if (changed.length === 0) return;
    this.figures = new Set(entities);
    for (const key of added) this.hideEntityDesired(key);
    this.refreshEntities(changed);
  }

  private bodyHidden(key: string): boolean { return key === this.concealed || this.crowd.has(key); }

  /** Hide the bodies around these eyes; null shows them again. True when any changed. */
  clearAround(eye: Vec3 | null): boolean {
    if (this.disposed || (!eye && this.crowd.size === 0)) return false;
    const before = this.crowd;
    const now = new Set<string>();
    if (eye) {
      for (const [key, { position }] of this.playerVisuals) {
        if (!position || key === this.concealed) continue;
        const above = eye[1] - position[1];
        const gap = Math.hypot(eye[0] - position[0], eye[2] - position[2]);
        if (above > 0 && above < CROWD_HEIGHT && gap < (before.has(key) ? CROWD_SHOW : CROWD_HIDE)) now.add(key);
      }
    }
    const added = [...now].filter(key => !before.has(key));
    const changed = [...added, ...[...before].filter(key => !now.has(key))];
    if (changed.length === 0) return false;
    this.crowd = now;
    for (const key of added) this.hideEntityDesired(key);
    this.refreshEntities(changed);
    return true;
  }

  setClanColors(enabled: boolean): void {
    if (this.clanColors === enabled || this.disposed) return;
    this.clanColors = enabled;
    this.visualContext.clanColors = enabled;
    const keys = new Set<string>();
    for (const [key, row] of this.diff.rows) {
      if (row.components.player) keys.add(key);
    }
    this.refreshEntities(keys);
  }

  setSnapshot(snapshot: Snapshot): void {
    if (this.disposed) return;
    // A seek keeps most rows, so apply only the differences when a world exists.
    const delta = this.diff.rows.size ? this.diff.deltaTo(snapshot) : null;
    if (delta) {
      // A seek does not continue the movements from before it.
      this.diff.dropMoves();
      this.applyDelta(delta, delta.tMs, true);
      if (this.diff.reorder(snapshot.entities)) {
        this.visualContext.rows = this.diff.rows;
        this.reorderVisuals();
      }
      return;
    }
    this.entityCache = [];
    this.labels = null;
    this.visualMap.clear();
    this.playerVisuals.clear();
    this.renderMatrices.clear();
    this.footprints.clear();
    this.desiredByEntity.clear();
    this.warningStore.clear();
    this.steady.clear();
    this.connections.clear();
    this.solidGrid = undefined;
    this.doors.clear();
    this.doors.advance(snapshot.tMs, true);
    const rows = this.diff.reset(snapshot);
    this.visualContext.rows = this.diff.rows;
    this.batches.reset();
    this.desired.clear();
    for (const row of rows) {
      if (row.components.io) this.connections.add(row.entity, row);
      // One IO warning per row: the excluded and visual paths both emit here.
      this.emitIoReference(row);
      if (this.isExcluded(row)) continue;
      const result = this.computeEntity(row.entity, this.diff.pose(row.entity));
      if (!result) continue;
      this.commitVisual(row.entity, result);
      if (result.wanted) {
        this.desiredByEntity.set(row.entity, result.wanted);
        const hidden = this.bodyHidden(row.entity) || this.figures.has(row.entity) || this.visibility.isHidden(result.view.prefabId, result.view.category);
        for (const [renderKey, value] of result.wanted) {
          if (hidden) {
            // The group stays, so showing the row again needs no load.
            this.batches.claim(renderKey, value.model);
          } else {
            this.desired.set(renderKey, value);
            this.batches.set(renderKey, value);
          }
        }
      }
    }
    this.connections.rebuild();
    this.batches.flush();
    // Unused models go last. Their release can push others out of the idle cache,
    // and the rows above count on the ones that were in memory.
    this.batches.disposeEmpty();
    this.connections.lay(this.renderMatrices, this.diff.poses, key => this.visualMap.has(key));
  }

  /** Off shows every recorded position as soon as the state has it. */
  setSmoothMovement(enable: boolean): void {
    if (this.disposed || !this.diff.setSmooth(enable)) return;
    this.applyDelta({ ...this.diff.snapshot, changed: [], removed: [] });
  }

  /** Draw the moving entities at `poseMs` without a new state. Returns false when
   * nothing moves. */
  movePoses(poseMs: number): boolean {
    if (this.disposed || !(this.diff.moving || this.doors.moving)) return false;
    const now = performance.now();
    const rest = now - this.movedAll < FAR_REST;
    if (!rest) this.movedAll = now;
    this.applyDelta({ ...this.diff.snapshot, changed: [], removed: [] }, poseMs, false, rest);
    return true;
  }

  /** Say which places, in the axes of the game, are so near that a step of `FAR_REST`
   * would show. */
  setNearby(nearby: (place: Vec3) => boolean): void { this.diff.nearby = nearby; }

  // Incremental playback: recompute changed rows + dependants.
  applyDelta(delta: AdvanceDelta, poseMs = delta.tMs, jump = false, rest = false): void {
    if (this.disposed) return;
    this.doors.advance(poseMs, jump);
    const priorConnectionEndpoints = this.connections.endpoints;
    let removedTopology = false;
    const state = this.diff.apply(delta, changed => {
      for (const key of changed.removed) {
        this.steady.delete(key);
        this.doors.forget(key);
        this.renderMatrices.delete(key);
        this.warningStore.clearEntity(key);
        this.warningStore.forgetRotation(key);
        if (this.connections.has(key)) removedTopology = true;
        this.connections.remove(key);
        this.removeEntityVisual(key);
        this.removeEntityDesired(key);
      }
      for (const key of changed.recompute) {
        if (this.diff.has(key)) this.warningStore.clearEntity(key);
      }
    }, poseMs, rest);
    for (const key of state.recompute) if (!this.moveSteady(key)) this.lookAgain(key);
    if (state.promoted) this.reorderVisuals();
    for (const row of state.ioChanged) {
      this.connections.remove(row.entity);
      this.connections.add(row.entity, row);
    }
    this.connections.relay(removedTopology || state.topology, state.recompute, priorConnectionEndpoints, this.renderMatrices, this.diff.poses, key => this.visualMap.has(key));
    this.batches.flush();
    this.batches.disposeEmpty();
  }

  /** Put an entity that only moved in its new place. Returns false when it may look
   * different than before. */
  private moveSteady(key: string): boolean {
    const last = this.steady.get(key);
    if (!last) return false;
    const { result, pose: before } = last;
    if (last.row !== this.diff.row(key)) return false;
    // Nothing shows a row without a look, wherever it goes.
    if (!result || !before) return true;
    const pose = this.diff.pose(key);
    if (pose?.rotationKnown !== before.rotationKnown || pose.composed !== before.composed || pose.spaceUnverified !== before.spaceUnverified) return false;
    const view = this.visualMap.get(key)!;
    const matrix = rendererMatrix(pose.matrix);
    view.position = _scratchV.setFromMatrixPosition(matrix).toArray();
    this.renderMatrices.set(key, matrix);
    this.footprints.put(key, view.prefabId === null ? null : this.catalog.prefabs[view.prefabId]?.name, matrix);
    this.labels?.put(view);
    const { wanted } = result;
    // A steady look has at most the body.
    if (wanted) for (const [renderKey, value] of wanted) wanted.set(renderKey, { ...value, matrix });
    this.applyEntityDesired(key, wanted);
    return true;
  }

  /** Evaluate a row that changed, and note when its next movements need less. */
  private lookAgain(key: string): void {
    const row = this.diff.row(key);
    const result = row && this.recomputeRow(key, row);
    if (row && !result && this.isExcluded(row) && !this.warningStore.has(key)) { this.steady.set(key, { row, result: null }); return; }
    const pose = this.diff.pose(key);
    // The place of a lock depends on more than its pose, and warnings are told anew.
    if (pose && result?.matrix && (result.wanted?.size ?? 0) <= 1 && !result.swings && !row!.components.lock && !this.warningStore.has(key)) this.steady.set(key, { row: row!, pose, result });
    else this.steady.delete(key);
  }

  /** Rows that keep their warnings do not report their IO slots again. */
  private recomputeRows(recompute: ReadonlySet<string>, keepWarnings: (key: string) => boolean): void {
    for (const key of recompute) {
      this.steady.delete(key);
      const row = this.diff.row(key);
      if (row) this.recomputeRow(key, row, keepWarnings(key));
    }
  }

  private recomputeRow(key: string, row: EntityState, keepWarnings = false): VisualResult | null {
    if (!keepWarnings) this.emitIoReference(row);
    if (this.isExcluded(row)) {
      this.removeEntityVisual(key);
      this.removeEntityDesired(key);
      return null;
    }
    const result = this.computeEntity(key, this.diff.pose(key));
    if (!result) return null;
    this.commitVisual(key, result);
    this.applyEntityDesired(key, result.wanted);
    return result;
  }

  /** A previously excluded row gained a visual this delta and was appended at the
   * end of visualMap, but its canonical row position is mid-list. The public lists
   * have to be made again; ordinary moves/spawns/removals keep the cached-array
   * fast paths. */
  private reorderVisuals(): void {
    this.disordered = true;
    this.entityCache = null;
    this.labels = null;
  }

  /** The visuals in the order of the rows. A long recording needs many milliseconds for
   * that, so it waits until somebody asks for a list. */
  private inOrder(): ReadonlyMap<string, EntityVisual> {
    if (!this.disordered) return this.visualMap;
    this.disordered = false;
    const ordered = new Map<string, EntityVisual>();
    for (const key of this.diff.rows.keys()) {
      const view = this.visualMap.get(key);
      if (view) ordered.set(key, view);
    }
    return this.visualMap = ordered;
  }

  private isExcluded(row: EntityState): boolean {
    const id = row.components.network.prefabId;
    return id !== null && id !== undefined && this.catalog.prefabs[id]?.category === 'excluded';
  }

  private poseWarn(code: string, entity: string, message: string): void {
    const row = this.diff.row(entity);
    const id = row?.components.network.prefabId;
    if (id === null || id === undefined || this.catalog.prefabs[id]?.category !== 'excluded') this.warningStore.push(entity, code, message);
  }

  private emitIoReference(row: EntityState): void {
    if (!row.components.io) return;
    for (const slot of [...(row.components.io.inputs ?? []), ...(row.components.io.outputs ?? [])]) {
      if (slot.connectedId && slot.connectedId !== '0' && (!slot.connectedEntity || slot.connectedToSlot === null || slot.connectedToSlot < 0)) {
        this.warningStore.push(row.entity, 'io-reference', 'An IO slot lacks a verified visible lifetime/slot endpoint.');
      }
    }
  }

  // One entity's visual decision shared by setSnapshot/applyDelta.
  private computeEntity(key: string, pose: Pose | undefined): VisualResult | null { return buildEntityVisual(key, pose, this.visualContext); }

  setConnectionsVisible(show: boolean): void { this.connections.setEnabled(show); }

  setPlayersVisible(show: boolean): void { this.applyVisibility('players', show); }
  setBuildingsVisible(show: boolean): void { this.applyVisibility('buildings', show); }
  setDoorsVisible(show: boolean): void { this.applyVisibility('doors', show); }
  setDeployablesVisible(show: boolean): void { this.applyVisibility('deployables', show); }
  /** Show or hide vehicles, and rows whose prefab the catalog does not know. */
  setPrefabsVisible(show: boolean): void { this.applyVisibility('prefabs', show); }

  /** Show or hide the rows of one toggle. Hidden rows keep their desired state,
   * so showing them again needs no recomputation. */
  private applyVisibility(toggle: keyof VisibilityToggles, show: boolean): void {
    if (this.disposed || !this.visibility.set(toggle, show)) return;
    const belongs = this.visibility.belongs(toggle);
    for (const [key, view] of this.visualMap) {
      if (!belongs(view)) continue;
      if (show && !this.visibility.isHidden(view.prefabId, view.category)) this.applyEntityDesired(key, this.desiredByEntity.get(key) ?? null);
      else if (!show) this.hideEntityDesired(key);
    }
    this.batches.flush();
    this.batches.disposeEmpty();
  }

  // X-ray overlay: players draw on top (depth off).
  setPlayerOverlay(enable: boolean): void {
    if (this.playerOverlay === enable || this.disposed) return;
    this.playerOverlay = enable;
    this.batches.setPlayerOverlay(enable);
  }

  // Commit one visual; updates reuse the live view object.
  private commitVisual(key: string, result: VisualResult): void {
    const { view, rotations } = result;
    if (result.matrix) this.renderMatrices.set(key, result.matrix);
    else this.renderMatrices.delete(key);
    this.footprints.put(key, view.prefabId === null ? null : this.catalog.prefabs[view.prefabId]?.name, result.matrix);
    const previous = this.visualMap.get(key);
    this.warningStore.trackPlacement(previous ?? null, view);
    this.warningStore.trackRotation(key, rotations);
    if (view.category === 'player') this.playerVisuals.set(key, previous ?? view);
    else this.playerVisuals.delete(key);
    if (previous) {
      previous.name = view.name;
      previous.category = view.category;
      previous.prefabId = view.prefabId;
      previous.position = view.position;
      previous.clanId = view.clanId;
      previous.selected = view.selected;
      previous.proxy = view.proxy;
      previous.rendered = view.rendered;
      previous.rawModel = view.rawModel;
      previous.renderKey = view.renderKey;
      previous.referenceProxy = view.referenceProxy;
      previous.placement = view.placement;
      this.labels?.put(previous);
      return;
    }
    this.visualMap.set(key, view);
    this.entityCache?.push(view);
    this.labels?.put(view);
  }

  private removeEntityVisual(key: string): void {
    const previous = this.visualMap.get(key);
    if (!previous) return;
    this.renderMatrices.delete(key);
    this.footprints.remove(key);
    this.warningStore.trackPlacement(previous, null);
    this.warningStore.forgetRotation(key);
    this.visualMap.delete(key);
    this.playerVisuals.delete(key);
    this.entityCache = null;
    this.labels?.drop(key);
  }

  // Diff desired entries; hidden categories track state for restore.
  private applyEntityDesired(key: string, next: Map<string, Desired> | null): void {
    this.putSolid(key, next);
    const prefabId = this.diff.row(key)?.components.network.prefabId;
    const category = prefabId === null || prefabId === undefined ? 'unknown' : this.catalog.prefabs[prefabId]?.category ?? 'unknown';
    const hidden = this.bodyHidden(key) || this.figures.has(key) || this.visibility.isHidden(prefabId, category);
    const previous = this.desiredByEntity.get(key);
    if (previous) {
      for (const [renderKey, old] of previous) {
        const fresh = next?.get(renderKey);
        if (fresh && fresh.model === old.model) continue;
        // A dropped renderKey leaves every active map, hidden or not, so a
        // later removal cannot strand the group key and leak the batch.
        this.batches.remove(renderKey, old.model);
        this.desired.delete(renderKey);
      }
    }
    if (!next) {
      if (previous) this.desiredByEntity.delete(key);
      return;
    }
    for (const [renderKey, value] of next) {
      const existing = this.desired.get(renderKey);
      if (existing && existing.model === value.model) {
        this.desired.set(renderKey, value);
        if (!hidden) this.batches.update(renderKey, value);
        continue;
      }
      // Hidden categories skip the active map so restore re-acquires groups.
      if (hidden) continue;
      this.desired.set(renderKey, value);
      this.batches.set(renderKey, value);
    }
    this.desiredByEntity.set(key, next);
  }

  /** Re-evaluate how rows look after a selection, colour, or model change. No row
   * moved, so poses stay; only a lock sits on the bounds of its host's model. */
  private refreshEntities(keys: Iterable<string>): void {
    const rows = new Set<string>();
    const locks = new Set<string>();
    for (const key of keys) {
      rows.add(key);
      this.addLocks(key, locks);
    }
    this.refreshRows(rows, locks);
  }

  /** Collect the locks that sit on an entity. */
  private addLocks(host: string, locks: Set<string>): void {
    for (const child of this.diff.children(host)) if (this.diff.row(child)?.components.lock) locks.add(child);
  }

  private refreshRows(rows: Set<string>, locks: ReadonlySet<string>): void {
    for (const key of locks) rows.add(key);
    // A row without a pose keeps the warning that says why it has none.
    const keep = (key: string): boolean => !this.diff.pose(key);
    for (const key of rows) if (!keep(key)) this.warningStore.clearEntity(key);
    this.recomputeRows(rows, keep);
    if (locks.size) this.connections.relay(false, locks, this.connections.endpoints, this.renderMatrices, this.diff.poses, key => this.visualMap.has(key));
    this.batches.flush();
    this.batches.disposeEmpty();
  }

  /** Show the instances of a model that has loaded. Each row was evaluated while
   * its model was missing, so only the result of the load changes: the proxy box
   * goes, the model comes. A failed load evaluates its rows again. */
  private modelSettled(model: string, renderKeys: readonly string[]): void {
    const entityOf = (renderKey: string): string => renderKey.slice(0, renderKey.indexOf('/'));
    if (!this.batches.isReady(model)) { this.refreshEntities(renderKeys.map(entityOf)); return; }
    const locks = new Set<string>();
    for (const renderKey of renderKeys) {
      const value = this.desired.get(renderKey);
      if (value) this.batches.update(renderKey, value);
      const key = entityOf(renderKey);
      const view = this.visualMap.get(key);
      // A skirt hangs below a body that has its own model.
      if (!view || renderKey !== `${view.renderKey}/body`) continue;
      this.dropProxy(key, view);
      this.addLocks(key, locks);
    }
    this.refreshRows(new Set(), locks);
  }

  private dropProxy(key: string, view: EntityVisual): void {
    const proxy = `${view.renderKey}/proxy`;
    if (!view.proxy) return;
    if (this.desiredByEntity.get(key)?.delete(proxy)) {
      this.batches.remove(proxy, '$proxy');
      this.desired.delete(proxy);
    }
    this.warningStore.remove(key, LOADING.code, LOADING.message);
    // A building part always draws a labelled reference; see buildEntityVisual.
    view.proxy = view.referenceProxy = view.category === 'building';
    if (view.referenceProxy) this.poseWarn(REFERENCE.code, key, REFERENCE.message);
  }

  /** Remove one entity's render entries from the GPU batches and the active
   * desired map without dropping the recorded desiredByEntity state (kept for
   * the restore path of the hide toggles). Group keys stay intact so
   * a batch whose instances are all hidden is not disposed while hidden: a
   * disposed group would read as "Model is loading" on the next delta and
   * pollute the desired state with a proxy fallback. */
  private hideEntityDesired(key: string): void {
    const previous = this.desiredByEntity.get(key);
    if (!previous) return;
    for (const [renderKey, old] of previous) {
      this.batches.hide(renderKey, old.model);
      this.desired.delete(renderKey);
    }
  }

  private removeEntityDesired(key: string): void {
    this.solidGrid?.remove(key);
    const previous = this.desiredByEntity.get(key);
    if (!previous) return;
    for (const [renderKey, old] of previous) {
      this.batches.remove(renderKey, old.model);
      this.desired.delete(renderKey);
    }
    this.desiredByEntity.delete(key);
  }

  /** Asset, batch, instance, and pending-model counts. */
  private get usage() {
    return { ...this.assets.usage, ...this.batches.usage };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.doors.dispose();
    for (const handle of this.kept) handle.release();
    this.batches.dispose();
    this.connections.dispose(this.parent);
    this.desired.clear();
    this.desiredByEntity.clear();
    this.diff.clear();
    this.visualMap.clear();
    this.playerVisuals.clear();
    this.renderMatrices.clear();
    this.warningStore.clear();
    this.steady.clear();
    this.connections.clear();
    this.entityCache = null;
    this.labels = null;
  }
}
