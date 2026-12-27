import * as THREE from 'three';
import { GAME_MODEL, type AssetCatalog } from './assets.ts';
import type { CullView } from './cullView.ts';
import type { DrawLimits } from './instanceBatch.ts';
import { LOAD_PRIORITY } from './loadQueue.ts';
import { ModelGroup, type ModelSource } from './modelGroup.ts';
import { nativeQuaternion, rendererMatrix } from './poses.ts';
import { SolidGrid } from './solids/solidGrid.ts';
import type { SolidShape } from './solids/solidShape.ts';
import { USUAL_BIOME, type BiomeAt } from './world/biomes.ts';
import { Schedule } from './world/schedule.ts';
import { atStage, type PrefabScene, type SceneGroup } from './world/sceneFile.ts';
import { Shell } from './world/shell.ts';
import { Site, type Member } from './world/site.ts';
import { DISTANCE_DEFAULTS } from '../utils.ts';
import type { DecorPlacement, Vec3 } from '../replay/types.ts';

/** Default decor render distance in metres. */
export const DEFAULT_DECOR_DISTANCE = DISTANCE_DEFAULTS.decor;
/** Decor render distance bounds in metres. */
export const MIN_DECOR_DISTANCE = 0;
export const MAX_DECOR_DISTANCE = DISTANCE_DEFAULTS.max;
/** Camera travel in metres that re-runs the distance test. */
const CAMERA_MOVE_METRES = 1;

/** An object ends where its radius on the screen falls to this many pixels, at the
 * default render distance. Twice the distance halves the size. */
const END_PIXELS = 3;
/** The same for the parts of a monument, which has thousands of small ones. */
const PART_PIXELS = 6;
/** Allowed deviation of simplified meshes, in pixels. A map has too much of
 * everything to draw it in full detail. */
export const DECOR_DEVIATION = 0.8;
/** Inside this distance a monument consists of its real models, and beyond it of its
 * shell, in metres. */
const REACH = 220;
/** Models load a little before they are needed and stay a little longer. */
const LOAD_EARLY = 1.1, KEEP_LONGER = 1.4;
/** The full shell loads inside the first distance and goes beyond the second one. */
const FINE_SHELL = 700, COARSE_SHELL = 1100;
/** Seconds in which a shell gives way to the models that have loaded. */
const OPEN_SECONDS = 0.6;
/** Models that load at the same time. The rest waits, so that the ones that are
 * nearest when their turn comes go first. */
const MAX_LOADING = 32;
/** Milliseconds that one frame spends on filling batches. */
const FILL_BUDGET = 2.5;
/** Vertices of new models that one frame hands to the GPU. A larger model goes alone. */
const NEW_VERTICES = 60_000;
/** Batches that one frame disposes. */
const MAX_DISPOSED = 6;
/** Height in metres above which nobody sees the inside of an underwater lab. */
const LAB_HEIGHT = 4;
/** A tunnel shows for a camera that is less than this far above its middle. */
const TUNNEL_HEIGHT = 20;

/** Rocks, and places with walls. Trees, wires, and small things let a look through. */
const SOLID_SITE = /cliff|formation|iceberg|ice_sheet|shore_ice|\/cave|\/monument\/|\/tunnel|\/underwater-lab|\/wooden_cabins\//;
/** Smallest radius in metres of what counts there as a wall or a rock. */
const SOLID_RADIUS = 1.8;
/** Largest deviation in metres of a rock that stops a look. */
const SOLID_ERROR = 0.2;
/** Side of a cell in which rocks are looked up, in metres. */
const SOLID_CELL = 32;

const WHITE = new THREE.Color(0xffffff);
const _place = new THREE.Matrix4();
const _middle = new THREE.Vector3();

/** How the distance ends the objects of a batch. */
type Kind =
  /** A downloaded model, which has no simpler meshes: at the render distance. */
  | 'downloaded'
  /** By size alone. */
  | 'free'
  /** By size, and where the shell takes over. */
  | 'near';

/** A placement of the map, or something that the game has spawned. */
export interface Placement extends DecorPlacement {
  readonly spawned?: {
    /** Where its size lies between the smallest and the largest one, from 0 to 1. */
    readonly share: number;
    /** How much of an ore is gone: the number of its look. */
    readonly stage: number;
  };
}

/** All instances of one model that end in the same way. */
interface Batch {
  readonly key: string;
  readonly model: string;
  readonly kind: Kind;
  readonly group: ModelGroup;
  readonly members: Set<Member>;
  state: 'waiting' | 'loading' | 'settled';
  /** Distance in radii at which the game hides it, if it is a small part. */
  readonly end: number;
  /** Distance in radii of the nearest instance when somebody asked last. */
  ratio: number;
}

interface Prefab {
  readonly id: number;
  /** Undefined while it loads. Null when nobody has a model. */
  scene?: PrefabScene | null;
  /** Placements that wait for the scene. */
  readonly waiting: Map<string, Placement>;
  readonly sites: Set<Site>;
}

/** Everything of the map that does not move: rocks, monuments, tunnels, power lines,
 * and the trees that the demo recorded. The installed game says what a prefab
 * consists of. Without it, only the prefabs with a downloaded model show. A prefab
 * that nobody has a model for shows nothing.
 *
 * A monument has thousands of parts. Its models load when the camera comes near, and
 * one coarse shell stands in for all of them from afar. */
export class DecorObjects {
  private readonly parent: THREE.Group;
  private readonly catalog: AssetCatalog;
  private readonly assets: ModelSource;
  private readonly prefabs = new Map<number, Prefab>();
  private readonly sites = new Map<string, Site>();
  /** The few sites that have a shell. */
  private readonly shelled = new Set<Site>();
  private readonly owners = new Map<string, Prefab>();
  private readonly batches = new Map<string, Batch>();
  /** Batches whose model has not been asked for. */
  private waiting: Batch[] = [];
  private waitingSorted = true;
  private loading = 0;
  /** Loaded members whose instances are not in their batch yet. */
  private jobs: Member[] = [];
  /** Keys of each set of fixed placements. */
  private readonly fixed = new Map<string, string[]>();
  /** The key that shows at each place, and the placements that hide behind it. */
  private readonly spots = new Map<string, { shown: string; readonly hidden: Map<string, Placement> }>();
  private readonly spotOf = new Map<string, string>();
  private readonly errors = new Map<string, string>();
  private maxDistance = DEFAULT_DECOR_DISTANCE;
  private deviation = DECOR_DEVIATION;
  private biomeAt?: BiomeAt;
  /** Size of one metre at a distance of one metre, in pixels. */
  private pixels = 1250;
  private disposed = false;
  private readonly camera = new THREE.Vector3();
  private haveCamera = false;
  /** Every site needs a new look. */
  private dirty = true;
  /** Sites that have come since the last look. */
  private fresh: Site[] = [];
  /** When each site needs its next look, in metres of the camera. */
  private readonly looks = new Schedule<Site>();
  /** Metres that the camera has gone in all. */
  private travelled = 0;
  /** Loaded shells that are not shown yet. */
  private shells: (() => number)[] = [];
  /** Batches that nothing uses any more. */
  private readonly unused: ModelGroup[] = [];
  private lastFrame = 0;
  /** What stops a look, once somebody has asked for it. */
  private solidGrid?: SolidGrid;

  constructor(parent: THREE.Group, catalog: AssetCatalog, assets: ModelSource) {
    this.parent = parent; this.catalog = catalog; this.assets = assets;
  }

  /** Model load errors, one per failed model. */
  get loadErrors(): string[] { return [...this.errors].map(([model, error]) => `${model}: ${error}`); }

  /** Placements with something to show, and the models that are loaded or loading. */
  get usage(): Readonly<{ sites: number; models: number; waiting: number }> {
    return { sites: this.sites.size, models: this.batches.size, waiting: this.waiting.length + this.loading + this.jobs.length + this.shells.length };
  }

  /** Rocks and the walls of monuments that are on the screen, by their place. It is made
   * when somebody asks for it, and kept up to date from then on. */
  get solids(): SolidGrid {
    if (!this.solidGrid) {
      this.solidGrid = new SolidGrid(SOLID_CELL);
      for (const batch of this.batches.values()) for (const member of batch.members) if (member.placed) this.putSolid(member, batch);
    }
    return this.solidGrid;
  }

  private putSolid({ site, group: { center, radius, first, count } }: Member, { group }: Batch): void {
    const grid = this.solidGrid;
    if (!grid || radius * site.scale < SOLID_RADIUS || !SOLID_SITE.test(site.scene.path)) return;
    const shape = (): SolidShape | undefined => group.batch?.solid(SOLID_ERROR, false);
    for (let index = first; index < first + count; index++) {
      const matrix = site.place(index, new THREE.Matrix4());
      _middle.fromArray(center).applyMatrix4(matrix);
      grid.put(`${site.key}/${index}`, { matrix, shape }, _middle, radius * matrix.getMaxScaleOnAxis());
    }
  }

  private dropSolid({ site, group: { first, count } }: Member): void {
    if (this.solidGrid) for (let index = first; index < first + count; index++) this.solidGrid.remove(`${site.key}/${index}`);
  }

  /** Clamp the render distance to 0..2000 m. A non-finite value is ignored. */
  setMaxDistance(value: number): void {
    if (!Number.isFinite(value)) return;
    const next = Math.min(Math.max(value, MIN_DECOR_DISTANCE), MAX_DECOR_DISTANCE);
    if (next === this.maxDistance) return;
    this.maxDistance = next;
    this.dirty = true;
  }

  /** Let simplified meshes deviate by this many pixels. */
  setDeviation(pixels: number): void { this.deviation = pixels; }

  /** Take the biomes of another map, or none. Some parts of a prefab, such as the
   * surface of a cliff, depend on them. */
  setBiomes(biomeAt: BiomeAt | undefined): void {
    this.biomeAt = biomeAt;
    for (const site of this.sites.values()) {
      if (!site.scene.groups.some(({ biome }) => biome !== undefined)) continue;
      this.deactivate(site);
      this.settle(site);
    }
    this.dirty = true;
  }

  private settle(site: Site): void { site.settle(this.biomeAt ?? (() => USUAL_BIOME)); }

  /** Replace the placements of the map, or its rail tracks. */
  setPlacements(placements: readonly DecorPlacement[], set: 'map' | 'rail' = 'map'): void {
    if (this.disposed) return;
    for (const key of this.fixed.get(set) ?? []) this.remove(key);
    this.errors.clear();
    this.fixed.set(set, placements.map((placement, index) => {
      const key = `${set}${index}`;
      this.add(key, placement);
      return key;
    }));
  }

  /** Show one more placement, or move the one with this key. The map and the demo can
   * both have the same tree, which then shows once. */
  add(key: string, placement: Placement): void {
    if (this.disposed) return;
    this.remove(key);
    const name = `${placement.prefabId} ${placement.position.map(value => Math.round(value * 2)).join(' ')}`;
    this.spotOf.set(key, name);
    const spot = this.spots.get(name);
    if (spot) { spot.hidden.set(key, placement); return; }
    this.spots.set(name, { shown: key, hidden: new Map() });
    this.show(key, placement);
  }

  remove(key: string): void {
    const name = this.spotOf.get(key);
    const spot = name === undefined ? undefined : this.spots.get(name);
    if (name === undefined || !spot) return;
    this.spotOf.delete(key);
    if (spot.hidden.delete(key)) return;
    this.hide(key);
    const next = spot.hidden.entries().next().value;
    if (!next) { this.spots.delete(name); return; }
    [spot.shown] = next;
    spot.hidden.delete(spot.shown);
    this.show(...next);
  }

  private show(key: string, placement: Placement): void {
    const prefab = this.prefabFor(placement.prefabId);
    this.owners.set(key, prefab);
    if (prefab.scene) this.addSite(prefab, key, placement, prefab.scene);
    else if (prefab.scene === undefined) prefab.waiting.set(key, placement);
  }

  private hide(key: string): void {
    const prefab = this.owners.get(key);
    if (!prefab) return;
    this.owners.delete(key);
    prefab.waiting.delete(key);
    const site = this.sites.get(key);
    if (!site) return;
    this.deactivate(site);
    site.removed = true;
    site.shell?.dispose();
    site.shell = undefined;
    prefab.sites.delete(site);
    this.sites.delete(key);
    this.shelled.delete(site);
  }

  private prefabFor(id: number): Prefab {
    let prefab = this.prefabs.get(id);
    if (prefab) return prefab;
    prefab = { id, waiting: new Map(), sites: new Set() };
    this.prefabs.set(id, prefab);
    const request = this.assets.prefabScene?.(id);
    if (!request) prefab.scene = this.downloaded(id);
    else {
      const settle = (scene: PrefabScene | null): void => {
        prefab.scene = scene;
        if (scene && !this.disposed) for (const [key, placement] of prefab.waiting) this.addSite(prefab, key, placement, scene);
        prefab.waiting.clear();
      };
      request.then(settle, () => { settle(this.downloaded(id)); });
    }
    return prefab;
  }

  /** The downloaded model of a prefab as a scene. Its size is not known yet, so it
   * always counts as near. */
  private downloaded(id: number): PrefabScene | null {
    if (this.catalog.prefabs[id]?.kind !== 'decor') return null;
    // Decor has no grades or skins; the default binding is the model.
    const model = this.catalog.bindings[`${id}:default`]?.model;
    if (!model) return null;
    const sphere = { center: [0, 0, 0] as Vec3, radius: Infinity };
    return { path: '', shell: null, ...sphere, groups: [{ model, ...sphere, first: 0, count: 1 }], places: IDENTITY_PLACE };
  }

  private addSite(prefab: Prefab, key: string, placement: Placement, scene: PrefabScene): void {
    const site = new Site(key, placedAt(placement, scene), placement.spawned ? atStage(scene, placement.spawned.stage) : scene);
    this.settle(site);
    this.sites.set(key, site);
    if (scene.shell) this.shelled.add(site);
    prefab.sites.add(site);
    this.fresh.push(site);
  }

  /** Follow the camera (renderer space). Call it once for each frame. */
  update(camera: THREE.Vector3): void {
    if (this.disposed) return;
    const moved = this.haveCamera ? this.camera.distanceTo(camera) : 0;
    if (this.dirty || this.fresh.length || !this.haveCamera || moved >= CAMERA_MOVE_METRES) {
      this.camera.copy(camera);
      this.haveCamera = true;
      this.travelled += moved;
      const { travelled } = this;
      const due = this.looks.due(travelled);
      if (this.dirty) this.looks.clear();
      const sites = this.dirty ? this.sites.values() : [...due, ...this.fresh];
      this.dirty = false;
      this.fresh = [];
      for (const site of sites) if (!site.removed) this.looks.add(site, travelled + Math.max(CAMERA_MOVE_METRES, this.look(site)));
    }
    this.startLoads();
    this.fill();
    for (let count = 0; count < MAX_DISPOSED && this.unused.length; count++) this.unused.pop()!.dispose();
  }

  /** Distance in radii at which an object ends. */
  private get end(): number { return this.pixels * this.maxDistance / (END_PIXELS * DEFAULT_DECOR_DISTANCE); }

  /** Distance in radii at which the game hides a small part. It follows the render
   * distance like everything else. */
  private endOf({ end, radius }: SceneGroup): number {
    return end === undefined ? Infinity : end / radius * this.maxDistance / DEFAULT_DECOR_DISTANCE;
  }

  /** Decide what of a site is near enough. Returns how far the camera can go before
   * the answer may change. */
  private look(site: Site): number {
    const { scene } = site;
    const { end } = this;
    const distance = site.distance(this.camera);
    const limit = scene.shell ? REACH : site.radius * end;
    const ceiling = this.ceiling(site);
    const hidden = end === 0 || this.camera.y > ceiling;
    let step = Math.abs(this.camera.y - ceiling);
    if (scene.shell) {
      this.lookAtShell(site, scene.shell, distance, hidden);
      step = Math.min(step, Math.abs(distance - (site.shellLevel === 0 ? COARSE_SHELL : FINE_SHELL)));
    }
    if (hidden) {
      this.deactivate(site);
      return step;
    }
    if (distance > limit * (site.active ? KEEP_LONGER : LOAD_EARLY)) {
      this.deactivate(site);
      return Math.min(step, distance - limit * LOAD_EARLY);
    }
    if (!site.active) {
      site.active = true;
      const kind: Kind = scene.path === '' ? 'downloaded' : scene.shell ? 'near' : 'free';
      site.members = site.groups.map(group => ({ site, group, batch: `${kind} ${group.model}`, wanted: false, placed: false }));
    }
    // One model without an end of its own is as large as its site.
    const whole = site.members.length === 1 && site.members[0].group.end === undefined;
    // Farther away the whole site rests.
    step = Math.min(step, limit * KEEP_LONGER - distance);
    for (const member of site.members) {
      const near = whole ? { ratio: (distance + site.radius) / site.radius, distance, least: site.radius } : site.nearest(member.group, this.camera);
      const last = Math.min(end, this.endOf(member.group));
      /** Metres that the camera must at least go before the part ends, below zero, or
       * begins. */
      const beyond = (share: number): number => Math.max((near.ratio - last * share) * near.least, scene.shell ? near.distance - REACH * share : -Infinity);
      const wanted = site.radius === Infinity || beyond(member.wanted ? KEEP_LONGER : LOAD_EARLY) < 0;
      if (wanted !== member.wanted) this.want(member, wanted, near.ratio);
      step = Math.min(step, Math.abs(beyond(wanted ? KEEP_LONGER : LOAD_EARLY)));
    }
    return site.radius === Infinity ? Infinity : step;
  }

  /** Rooms below the ground or the sea cost time, but only show from inside: they
   * vanish for a camera above this height. */
  private ceiling({ scene: { path }, center }: Site): number {
    if (path.includes('/autospawn/underwater-lab')) return LAB_HEIGHT;
    return path.includes('/autospawn/tunnel') && !path.includes('/tunnel-entrance') ? center.y + TUNNEL_HEIGHT : Infinity;
  }

  private lookAtShell(site: Site, name: string, distance: number, hidden: boolean): void {
    if (hidden) {
      site.shell?.dispose();
      site.shell = undefined;
      site.shellLevel = -1;
      return;
    }
    const level = distance < FINE_SHELL || (site.shellLevel === 0 && distance < COARSE_SHELL) ? 0 : 1;
    if (level === site.shellLevel || !this.assets.shell) return;
    site.shellLevel = level;
    this.assets.shell(name, level).then(model => {
      this.shells.push(() => {
        if (this.disposed || site.removed || site.shellLevel !== level) {
          for (const geometry of model.geometries) geometry.dispose();
          return 0;
        }
        if (site.shell) site.shell.replace(model);
        else {
          site.shell = new Shell(this.parent, model, site.matrix, site.center, site.radius);
          site.shell.setReach(site.reach);
        }
        this.shellsChanged = true;
        return model.geometries[0].getAttribute('position').count;
      });
    }, (error: unknown) => { this.errors.set(name, String(error)); });
  }
  private shellsChanged = false;

  private deactivate(site: Site): void {
    if (!site.active) return;
    for (const member of site.members) if (member.wanted) this.want(member, false, 0);
    site.members = [];
    site.active = site.ready = false;
    site.reach = 0;
    site.shell?.setReach(0);
  }

  private want(member: Member, wanted: boolean, ratio: number): void {
    member.wanted = wanted;
    let batch = this.batches.get(member.batch);
    if (wanted) {
      if (!batch) {
        const [kind, model] = splitOnce(member.batch);
        batch = { key: member.batch, model, kind, group: new ModelGroup(this.parent), members: new Set(), state: 'waiting', end: member.group.end === undefined ? Infinity : member.group.end / member.group.radius, ratio };
        this.batches.set(member.batch, batch);
        this.waiting.push(batch);
      }
      batch.members.add(member);
      batch.ratio = Math.min(batch.ratio, ratio);
      if (batch.state === 'settled') this.jobs.push(member);
      else this.waitingSorted = false;
      return;
    }
    if (!batch) return;
    if (member.placed) this.dropSolid(member);
    batch.members.delete(member);
    if (batch.members.size === 0) this.drop(batch);
    else if (member.placed) {
      const { first, count } = member.group;
      for (let index = first; index < first + count; index++) batch.group.batch?.remove(`${member.site.key}/${index}`);
    }
    member.placed = false;
  }

  private drop(batch: Batch): void {
    this.batches.delete(batch.key);
    if (batch.state === 'waiting') this.waiting.splice(this.waiting.indexOf(batch), 1);
    if (batch.state === 'loading') this.loading--;
    batch.group.batch?.hide();
    this.unused.push(batch.group);
  }

  /** Ask for the models that are largest on the screen. */
  private startLoads(): void {
    if (!this.waiting.length || this.loading >= MAX_LOADING) return;
    if (!this.waitingSorted) this.waiting.sort((a, b) => b.ratio - a.ratio);
    this.waitingSorted = true;
    while (this.waiting.length && this.loading < MAX_LOADING) {
      const batch = this.waiting.pop()!;
      const current = (): boolean => !this.disposed && this.batches.get(batch.key) === batch;
      batch.state = 'loading';
      this.loading++;
      const settle = (): void => {
        this.loading--;
        batch.state = 'settled';
        if (batch.group.error) this.errors.set(batch.model, batch.group.error);
        for (const member of batch.members) this.jobs.push(member);
      };
      const key = batch.kind === 'downloaded' ? batch.model : `${GAME_MODEL}${batch.model}`;
      batch.group.load(key, this.assets, LOAD_PRIORITY.decor, current, settle);
      // A model in memory is there at once, without a call.
      if (batch.group.batch ?? batch.group.error) settle();
    }
  }

  /** Put the instances of loaded models into their batches, a few in each frame. */
  private fill(): void {
    let vertices = 0;
    while (this.shells.length && vertices < NEW_VERTICES) vertices += this.shells.shift()!();
    if (!this.jobs.length) return;
    const end = performance.now() + FILL_BUDGET;
    let done = 0;
    while (done < this.jobs.length && vertices < NEW_VERTICES && performance.now() < end) {
      const member = this.jobs[done++];
      const batch = this.batches.get(member.batch);
      if (!member.wanted || member.placed || !batch?.members.has(member)) continue;
      member.placed = true;
      const instances = batch.group.batch;
      if (!instances) continue;
      const { site, group: { first, count } } = member;
      if (instances.count === 0) vertices += instances.vertexCount;
      instances.reserve(instances.count + count);
      for (let index = first; index < first + count; index++) instances.set(`${site.key}/${index}`, site.place(index, _place), WHITE);
      instances.flush();
      this.putSolid(member, batch);
    }
    this.jobs.splice(0, done);
  }

  /** Select the instances that draw in this view. Returns true when any changed. */
  cull(view: CullView): boolean {
    if (view.pixels > 0 && view.pixels !== this.pixels) {
      this.pixels = view.pixels;
      this.dirty = true;
    }
    const pixels = this.maxDistance > 0 ? END_PIXELS * DEFAULT_DECOR_DISTANCE / this.maxDistance : Infinity;
    const limits: Record<Kind, DrawLimits> = {
      downloaded: { pixels: this.maxDistance > 0 ? 0 : Infinity, reach: this.maxDistance, deviation: this.deviation },
      free: { pixels, reach: Infinity, deviation: this.deviation },
      near: { pixels: pixels * PART_PIXELS / END_PIXELS, reach: REACH, deviation: this.deviation },
    };
    let changed = this.shellsChanged;
    this.shellsChanged = false;
    const share = this.maxDistance / DEFAULT_DECOR_DISTANCE;
    for (const { group, kind, end } of this.batches.values()) {
      const own = limits[kind];
      group.batch?.setLimits(end === Infinity ? own : { ...own, pixels: Math.max(own.pixels, view.pixels / (end * share)) });
      if (group.batch?.cull(view)) changed = true;
    }
    const now = performance.now();
    const step = Math.min(now - this.lastFrame, 50) / 1000 / OPEN_SECONDS * REACH;
    this.lastFrame = now;
    for (const site of this.shelled) {
      if (this.openShell(site, step)) changed = true;
      site.shell?.cull(view, this.deviation);
    }
    return changed || this.jobs.length > 0;
  }

  /** Let the shell give way once all near models are on the screen. */
  private openShell(site: Site, step: number): boolean {
    if (!site.active || site.reach === REACH) return false;
    site.ready ||= site.members.length > 0 && site.members.every(member => !member.wanted || member.placed);
    if (!site.ready) return false;
    site.reach = Math.min(REACH, Math.max(site.reach, site.distance(this.camera)) + step);
    site.shell?.setReach(site.reach);
    return true;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const { group } of this.batches.values()) group.dispose();
    for (const group of this.unused) group.dispose();
    // The rest only frees its geometry now.
    for (const show of this.shells) show();
    for (const site of this.sites.values()) site.shell?.dispose();
    this.batches.clear();
    this.sites.clear();
    this.shelled.clear();
    this.prefabs.clear();
    this.owners.clear();
    this.spots.clear();
    this.spotOf.clear();
    this.waiting = [];
    this.jobs = [];
  }
}

const _scale = new THREE.Vector3();

/** Transform of a placement in renderer space. The scale of the map takes the place of
 * the one in the prefab, and what the game spawns grows from that of the prefab. */
function placedAt({ position, rotation, scale, spawned }: Placement, { root, growth }: PrefabScene): THREE.Matrix4 {
  _scale.fromArray(scale);
  if (spawned && growth) {
    const { least, most } = growth;
    _scale.fromArray(least.map((from, axis) => from + (most[axis] - from) * spawned.share));
  } else if (!spawned && root) _scale.divide(new THREE.Vector3(...root));
  return rendererMatrix(new THREE.Matrix4().compose(new THREE.Vector3(...position), nativeQuaternion(rotation), _scale));
}

const IDENTITY_PLACE = new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]);

/** The kind and the model in the key of a batch. */
function splitOnce(key: string): [Kind, string] {
  const at = key.indexOf(' ');
  return [key.slice(0, at) as Kind, key.slice(at + 1)];
}
