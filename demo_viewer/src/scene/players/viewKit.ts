import * as THREE from 'three';
import type { LoadedModel, Surface } from '../localModels.ts';
import { modelParts } from '../modelParts.ts';
import type { Skin } from '../skins.ts';
import { LayerPlayer, Parameters, type ClipSource } from './animator.ts';
import { modelLevel, settle } from './look.ts';
import { BoneTexture } from './skeletons.ts';
import { Placed, Pose, restPose } from './pose.ts';
import type { Lease, PartAsset, PlayerFiles, Thing } from './playerFiles.ts';
import { matrixOf, type Character, type Paint, type Rows, type ViewAim, type ViewPlace, type ViewRecord } from './rig.ts';

// One thing in the hands as its owner sees it: hands, gloves, the thing, and its parts, on
// a skeleton of their own that only the first person has.

/** Everything that decides what a kit looks like. */
export interface KitLook {
  readonly thing: Thing;
  readonly worn: readonly Thing[];
  readonly steamId: string;
  readonly chosen: { readonly packed: string; readonly extra: number } | null;
}

interface Place { readonly bone: number | null; readonly at: THREE.Matrix4 }
/** Through what the player aims. */
interface Sight extends ViewAim<Place> { /** What covers the screen then. */ readonly scope: THREE.Mesh | null }
interface Mounted { readonly place: Place; readonly world: THREE.Matrix4 }

/** The signals of the game, with the movements that a thing may have for each. The first
 * that it knows counts. */
const MOVEMENTS: Readonly<Record<number, readonly string[]>> = {
  0: ['attack', 'fire'], 1: ['attack2', 'attack'], 2: ['dryfire'], 3: ['reload', 'StartFractionalReload'], 4: ['deploy'], 10: ['throw'], 16: ['admire'],
};
const RELOAD = 3;
/** The numbers by which machines choose one of some attacks. */
const RANDOM = ['randomAttack', 'attack_random', 'lastAttack'], ATTACKS = 4;
/** Seconds after which a thing rests in the hands that a player has just drawn. */
const DRAWN = 3;
/** Finest parts always: they are close to the eye. */
const ERROR = 0.0005;

const placeOf = ({ bone, at }: ViewPlace): Place => ({ bone, at: matrixOf(at) });

const _bone = new THREE.Matrix4(), _look = new THREE.Matrix4(), _at = new THREE.Matrix4();
const _eye = new THREE.Vector3(), _target = new THREE.Vector3(), _up = new THREE.Vector3(), _from = new THREE.Vector3(), _side = new THREE.Vector3();
const _turn = new THREE.Quaternion(), _still = new THREE.Quaternion(), ONE = new THREE.Vector3(1, 1, 1);

/** What turns the frame of the eyes so that a sight stands before the eye, for a `share` of
 * the way. The eye goes to the middle, and the target before it. */
export function aimShift(eye: THREE.Vector3, target: THREE.Vector3, up: THREE.Vector3, share: number, out: THREE.Matrix4): THREE.Matrix4 {
  if (share <= 0) return out.identity();
  _look.lookAt(target, eye, up);
  _turn.setFromRotationMatrix(_look).invert().slerp(_still, 1 - share);
  // The eye itself goes straight to its place while the thing turns.
  return out.compose(_from.copy(eye).multiplyScalar(1 - share).sub(_side.copy(eye).applyQuaternion(_turn)), _turn, ONE);
}

/** One thing, ready to draw. */
export class ViewKit {
  /** Hands and thing, in the frame of the eyes: x to the left, y up, z ahead. */
  readonly group = new THREE.Group();
  readonly world = new THREE.Matrix4();
  readonly sight: Sight | null;
  private readonly record: ViewRecord;
  private readonly bones: BoneTexture;
  /** Transforms from the rest pose, three rows of four numbers for each bone. */
  private readonly skin: Float32Array;
  private readonly rest: Pose;
  private readonly still: Placed;
  private readonly pose: Pose;
  private readonly layer: Pose;
  private readonly placed: Placed;
  private readonly parameters: Parameters;
  private readonly layers: readonly LayerPlayer[];
  /** The parameters for which transitions wait. */
  private readonly awaited: ReadonlySet<string>;
  private readonly root: THREE.Matrix4;
  private readonly mounted: Mounted[] = [];
  private readonly leases: { release(): void }[];
  private posed = false;

  private constructor(record: ViewRecord, clips: ClipSource, leases: { release(): void }[], sight: Sight | null) {
    const count = record.bones.length;
    this.record = record;
    this.leases = leases;
    this.sight = sight;
    this.root = matrixOf(record.root);
    this.bones = new BoneTexture(count);
    this.skin = new Float32Array(count * 12);
    this.rest = restPose(record.bones);
    this.still = new Placed(count);
    this.still.place(record.bones, this.rest);
    this.pose = new Pose(count);
    this.pose.copy(this.rest);
    this.layer = new Pose(count);
    this.placed = new Placed(count);
    const { controller } = record;
    this.parameters = new Parameters(controller);
    const transitions = [...Object.values(controller.states).flatMap(state => state.transitions), ...Object.values(controller.machines).flatMap(machine => machine.any)];
    this.awaited = new Set(transitions.flatMap(({ conditions }) => conditions.map(({ parameter }) => parameter)));
    this.layers = controller.layers.map(layer => new LayerPlayer(controller, layer, count, clips));
    for (const layer of this.layers) layer.overrides = record.clips;
    this.group.matrixAutoUpdate = this.group.matrixWorldAutoUpdate = false;
  }

  /** Load everything of a thing. Null when the game has no such view of it. */
  static async load(files: PlayerFiles, { thing, worn, steamId, chosen }: KitLook): Promise<ViewKit | null> {
    const [dressing, character, ...clothes] = await Promise.all([files.thing(thing), files.character(steamId, chosen, null), ...worn.map(one => files.item(one.name))]);
    const item = dressing.item?.name ?? thing.name;
    const record = await files.view(item);
    if (!record) return null;
    const leases: { release(): void }[] = [];
    const clips = files.viewClips(item);
    try {
      const gloves = record.hands ? clothes.flatMap(one => one?.wear?.gloves ?? []) : [];
      const names = ['own', ...(record.hands && !gloves.some(({ whole }) => whole) ? ['hands'] : []), ...gloves.map(({ part }) => part.replace(/\.prefab$/, '') + '.prefab')];
      const dressed = await Promise.all(names.map(async name => {
        // Some things have no mesh of their own, and one broken glove must not hide the thing.
        const part = await files.viewPart(item, name).catch(() => null);
        if (!part) return null;
        leases.push(part);
        const surfaces = surfacesOf(files, part, character, name === 'own' ? dressing.skin?.paints : undefined);
        leases.push(...[...surfaces.values()].flatMap(surface => surface ?? []));
        await Promise.all([...surfaces.values()].map(surface => surface?.ready));
        return { part, surfaces };
      }));
      const mounts = await Promise.all(dressing.mods.map(async ({ prefab, socket }) => {
        const found = record.sockets[socket] as ViewPlace | undefined;
        const mod = found && await files.viewMod(prefab).catch(() => null);
        if (!mod) return null;
        const place = placeOf(found);
        const lease = await files.model(mod.model);
        leases.push(lease);
        const model = lease.value;
        const scope = mod.scope && files.scope(mod.scope);
        if (scope) { leases.push(scope); await scope.ready; }
        const on = (rows: Rows): Place => ({ bone: place.bone, at: matrixOf(rows).premultiply(place.at) });
        const sight: Sight | null = mod.aim && { ...mod.aim, eye: on(mod.aim.eye), target: on(mod.aim.target), scope: scope && screen(scope.material) };
        return { model, place, sight };
      }));
      const own: Sight | null = record.aim && { ...record.aim, eye: placeOf(record.aim.eye), target: placeOf(record.aim.target), scope: null };
      const sight = mounts.find(mount => mount?.sight)?.sight ?? own;
      const kit = new ViewKit(record, clips, leases, sight);
      for (const one of dressed) if (one) kit.dress(one.part, one.surfaces);
      for (const mount of mounts) if (mount) kit.mount(mount.model, mount.place);
      const all = new THREE.Group();
      all.children = [...kit.group.children, ...(sight?.scope ? [sight.scope] : [])];
      await files.prepare(all);
      return kit;
    } catch (error) {
      for (const lease of leases) lease.release();
      throw error;
    }
  }

  private dress(part: Lease<PartAsset>, surfaces: ReadonlyMap<Paint, Surface | null>): void {
    for (const { geometry, paint } of part.value.levels[0]) {
      const surface = surfaces.get(paint);
      if (!surface) continue;
      const mesh = new THREE.SkinnedMesh(geometry, surface.material);
      mesh.bindMode = THREE.DetachedBindMode;
      mesh.bind(this.bones, new THREE.Matrix4());
      mesh.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 10);
      settle(mesh);
      mesh.matrixWorld = this.world;
      this.group.children.push(mesh);
    }
  }

  private mount(model: LoadedModel, place: Place): void {
    const world = new THREE.Matrix4();
    const level = modelLevel(model.levels, ERROR);
    for (const part of modelParts(model.root, 'none').parts) {
      const mesh = new THREE.Mesh(part.levels[Math.min(level, part.levels.length - 1)], part.material);
      settle(mesh);
      mesh.matrixWorld = world;
      mesh.userData.single = true;
      this.group.children.push(mesh);
    }
    this.mounted.push({ place, world });
  }

  /** Begin with drawing the thing, or with it at rest in the hands. */
  begin(draw: boolean): void {
    this.parameters.clearTriggers();
    for (const layer of this.layers) layer.reset();
    this.posed = false;
    if (draw) this.start('deploy');
    else this.move(DRAWN, 0, false);
  }

  /** A movement that the recording reports. */
  signal(signal: number, seed: number): void {
    const names: readonly string[] = MOVEMENTS[signal] ?? [];
    for (const name of RANDOM) this.parameters.set(name, seed % ATTACKS);
    names.some(name => this.start(name));
    // Some weapons end the movement in another way when there is ammunition again.
    if (signal === RELOAD) this.parameters.fire('ammo_true');
  }

  /** Begin a movement. The game fires a trigger where a transition waits for one, and goes
   * straight to the state otherwise. */
  private start(name: string): boolean {
    if (this.awaited.has(name)) { this.parameters.fire(name); return true; }
    return this.layers.some(layer => layer.show(name, 0));
  }

  /** Time passes. `aim` is the share of the way to the eye. */
  move(seconds: number, aim: number, aiming: boolean): void {
    const { parameters } = this;
    parameters.set('ironsightsEnabled', aim);
    parameters.set('ironsightstrength', aim);
    // A bow has a movement for each change.
    if (aiming !== (parameters.get('aiming') !== 0)) parameters.fire(aiming ? 'ready' : 'cancel');
    parameters.set('aiming', aiming);
    parameters.pass(seconds);
    // A long step in one piece would end in the middle of the first state.
    for (let left = seconds; left > 0; left -= 0.25) for (const layer of this.layers) layer.update(Math.min(left, 0.25), parameters);
    this.settle();
  }

  /** Take the pose of the state machine. */
  private settle(): void {
    const { pose, layer, rest, record: { bones }, placed, still, skin } = this;
    let any = false;
    for (const one of this.layers) {
      if (!one.sample(layer, any ? pose : rest)) continue;
      if (any) pose.mix(layer, 1, one.only); else pose.copy(layer);
      any = true;
    }
    this.posed ||= any;
    placed.place(bones, pose);
    placed.matrices(still, skin);
    this.bones.set(skin);
  }

  /** The movements are there. */
  get ready(): boolean { return this.posed; }

  /** Where something is in the frame of the eyes, before the thing goes to the eye. */
  private find({ bone, at }: Place, out: THREE.Matrix4): THREE.Matrix4 {
    out.copy(this.root);
    if (bone !== null) {
      const m = this.skin, i = bone * 12;
      out.multiply(_bone.set(m[i], m[i + 1], m[i + 2], m[i + 3], m[i + 4], m[i + 5], m[i + 6], m[i + 7], m[i + 8], m[i + 9], m[i + 10], m[i + 11], 0, 0, 0, 1));
    }
    return out.multiply(at);
  }

  /** The turn that brings the sight to the eye. */
  toEye(share: number, out: THREE.Matrix4): THREE.Matrix4 {
    const { sight } = this;
    if (!sight) return out.identity();
    this.find(sight.eye, _at);
    _up.setFromMatrixColumn(_at, 1);
    _eye.setFromMatrixPosition(_at);
    return aimShift(_eye, _target.setFromMatrixPosition(this.find(sight.target, _at)), _up, share, out);
  }

  /** Put everything into the world. `eyes` is the frame of the eyes. */
  place(eyes: THREE.Matrix4): void {
    this.world.multiplyMatrices(eyes, this.root);
    for (const { place, world } of this.mounted) this.find(place, world).premultiply(eyes);
  }

  /** Where shots leave the weapon, in the world. */
  muzzle(eyes: THREE.Matrix4, out: THREE.Matrix4): boolean {
    const { muzzle } = this.record;
    if (!muzzle) return false;
    this.find(placeOf(muzzle), out).premultiply(eyes);
    return true;
  }

  dispose(): void {
    for (const lease of this.leases) lease.release();
    this.leases.length = 0;
    this.sight?.scope?.geometry.dispose();
    this.bones.dispose();
    this.group.children = [];
  }
}

function surfacesOf(files: PlayerFiles, part: Lease<PartAsset>, character: Character, paints: Skin['paints'] | undefined): Map<Paint, Surface | null> {
  const surfaces = new Map<Paint, Surface | null>();
  for (const { paint } of part.value.levels[0]) {
    if (surfaces.has(paint)) continue;
    const changed = paints?.find(({ material }) => material === paint.material)?.look;
    surfaces.set(paint, changed === null ? null : paint.own ? files.skin(character[paint.own], true) : files.cloth(changed ?? paint.look));
  }
  return surfaces;
}

/** A triangle that covers the screen. */
function screen(material: THREE.Material): THREE.Mesh {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
  const mesh = new THREE.Mesh(geometry, material);
  settle(mesh);
  mesh.renderOrder = 1;
  return mesh;
}
