import * as THREE from 'three';
import type { EntityKey, EntityState, Vec3 } from '../../replay/types.ts';
import type { Front } from '../world/frame.ts';
import { PLAYER, POSE } from './motion.ts';
import type { PlayerFigures, PlayerWorld } from './playerFigures.ts';
import type { PlayerFiles } from './playerFiles.ts';
import { ViewKit, type KitLook } from './viewKit.ts';

// The hands and the weapon in the picture of a player through whose eyes the camera looks.

/** Longest step in seconds that still counts as time going by. */
const JUMP = 1;
/** Seconds after a change within which the player still draws the new thing. */
const DRAWS = 0.4;
/** Share of the way to the eye from which the picture of a sight covers the screen. */
const SCOPED = 0.9;
/** How much of the zoom of the world the weapon takes. The game draws it with a camera of
 * its own. [I: the size of a weapon at the eye, by pictures of the game.] */
const OWN_ZOOM = 0.35;
/** Metres that a weapon swings in a walk and in a run, `bobAmountWalk` and `bobAmountRun`
 * of the models, and the metres of a pair of steps. */
const BOB_WALK = 0.005, BOB_RUN = 0.02, STRIDE = 2.6, WALK = 2.8, RUN = 5.5;
/** Metres back and seconds of the push of a shot, `punchMagnitude` of the models. */
const PUNCH = 0.02, PUNCH_TIME = 0.15;
/** Where a weapon goes in a fast run: metres down, and radians downwards. [I] */
const LOWERED = 0.02, TILTED = 0.1;
const RUN_TIME = 0.12, PACE_TIME = 0.15;

/** A kit that is there, on its way, or, with null, nowhere in the game. */
interface Slot { kit?: ViewKit | null; readonly loading: Promise<void> }

const BACK = new THREE.Matrix4().makeRotationY(Math.PI);
const smooth = (share: number): number => share * share * (3 - 2 * share);
const towards = (seconds: number, time: number): number => 1 - Math.exp(-seconds / time);

const _shift = new THREE.Matrix4(), _sway = new THREE.Matrix4(), _euler = new THREE.Euler(), _turn = new THREE.Quaternion();
const _place = new THREE.Vector3(), ONE = new THREE.Vector3(1, 1, 1);

export class OwnView {
  /** Its near plane is close enough for hands. */
  readonly camera = new THREE.PerspectiveCamera(60, 1, 0.01, 30);
  private readonly files: PlayerFiles;
  private readonly figures: PlayerFigures;
  private readonly front: Front;
  private readonly changed: () => void;
  private readonly slots = new Map<string, Slot>();
  private readonly eyes = new THREE.Matrix4();
  private entity: EntityKey | null = null;
  private world?: PlayerWorld;
  private time = NaN;
  private uid = '';
  private drawnAt = -Infinity;
  private kit: ViewKit | null = null;
  private aim = 0;
  private sightZoom = 1;
  /** What the front shows while the user looks where the player looks. */
  private shown: readonly THREE.Object3D[] = [];
  private lookingAway = false;
  private running = 0;
  private pace = 0;
  private way = 0;
  private punch = 0;
  private feet: Vec3 | null = null;
  private seen: { readonly row: EntityState; readonly key: string; readonly others: readonly KitLook[] } | null = null;
  private loading = false;
  private news = false;
  private on = true;
  private disposed = false;

  constructor(figures: PlayerFigures, front: Front, changed: () => void) {
    this.figures = figures;
    this.files = figures.files;
    this.front = front;
    this.changed = changed;
    this.camera.matrixAutoUpdate = this.camera.matrixWorldAutoUpdate = false;
  }

  get enabled(): boolean { return this.on; }
  set enabled(on: boolean) { this.on = on; }

  setWorld(world: PlayerWorld | undefined): void {
    this.leave();
    this.world = world;
  }

  /** How much the picture zooms in now. */
  get zoom(): number { return this.lookingAway ? 1 : this.sightZoom; }

  /** The player looks through a sight, and so does the picture. */
  get sighted(): boolean { return !this.lookingAway && this.aim > 0.5; }

  /** The user looks away from where the player looks. The hands stay loaded. True when the
   * picture has changed. */
  setAway(away: boolean): boolean {
    if (away === this.lookingAway) return false;
    this.lookingAway = away;
    this.show(this.shown);
    return this.shown.length > 0;
  }

  private show(roots: readonly THREE.Object3D[]): void {
    this.shown = roots;
    this.front.fill(this.lookingAway ? [] : roots);
  }

  /** Nobody's eyes. */
  private leave(): void {
    for (const { kit } of this.slots.values()) kit?.dispose();
    this.slots.clear();
    this.entity = this.kit = this.seen = this.feet = null;
    this.uid = '';
    this.time = NaN;
    this.aim = this.running = this.pace = this.punch = 0;
    this.sightZoom = 1;
    this.show([]);
  }

  /** Follow the eyes of a player, or nobody with null. True when the picture has changed. */
  update(entity: EntityKey | null, timeMs: number): boolean {
    const { world } = this;
    const row = this.on && entity !== null && !this.disposed ? world?.row(entity) : undefined;
    if (!world || !row || entity === null) {
      if (this.entity === null) return false;
      this.leave();
      return true;
    }
    if (entity !== this.entity) { this.leave(); this.entity = entity; }
    const seconds = (timeMs - this.time) / 1000;
    let jumped = !(seconds >= 0 && seconds < JUMP);
    if (seconds === 0 && !this.news) return false;
    this.news = false;
    const from = this.time;
    this.time = timeMs;
    const flags = row.components.modelState?.flags ?? 0, status = row.components.flags?.player ?? 0;
    // A thing that comes late from the disk is where it would be by now.
    if (this.take(row, timeMs, jumped)) jumped = true;
    const passed = jumped ? Infinity : seconds;
    this.walk(world, entity, flags, passed);
    const kit = (status & (PLAYER.sleeping | PLAYER.incapacitated)) === 0 ? this.kit : null;
    const sight = kit?.sight ?? null;
    const aiming = (flags & POSE.aiming) !== 0;
    this.aim = jumped ? Number(aiming && sight !== null) : Math.min(Math.max(this.aim + (aiming && sight ? sight.up : -(sight?.down ?? 2)) * seconds, 0), 1);
    this.sightZoom = 1 + ((sight?.zoom ?? 1) - 1) * smooth(this.aim);
    if (!kit) { this.show([]); return true; }
    if (!jumped) {
      for (const { seq, tMs, signal } of this.figures.signalsOf(entity)) {
        if (tMs <= from || tMs > timeMs) continue;
        kit.signal(signal, seq);
        if (signal === 0) this.punch = 1;
      }
    }
    kit.move(jumped ? 0 : seconds, this.aim, aiming);
    this.punch = jumped ? 0 : Math.max(this.punch - seconds / PUNCH_TIME, 0);
    this.show(!kit.ready ? [] : sight?.scope && this.aim > SCOPED ? [sight.scope] : [kit.group]);
    return true;
  }

  /** Put the hands before the eyes of the player. `turn` is where the player looks, when
   * the camera looks a little beside it. */
  place(camera: THREE.PerspectiveCamera, turn: THREE.Quaternion | null): void {
    const { kit } = this;
    if (!kit || this.lookingAway) return;
    const own = this.camera;
    own.fov = camera.fov;
    own.aspect = camera.aspect;
    own.zoom = 1 + (this.zoom - 1) * OWN_ZOOM;
    own.updateProjectionMatrix();
    camera.updateMatrixWorld();
    own.matrixWorld.copy(camera.matrixWorld);
    own.matrixWorldInverse.copy(camera.matrixWorldInverse);
    const free = 1 - smooth(this.aim), run = this.running * free;
    const step = this.way / STRIDE * 2 * Math.PI;
    const swing = (this.pace < WALK ? BOB_WALK * this.pace / WALK : BOB_WALK + (BOB_RUN - BOB_WALK) * Math.min((this.pace - WALK) / (RUN - WALK), 1)) * free;
    _place.set(Math.sin(step) * swing, -Math.abs(Math.cos(step)) * swing - LOWERED * run, -PUNCH * this.punch);
    _sway.compose(_place, _turn.setFromEuler(_euler.set(TILTED * run, 0, 0)), ONE);
    if (turn) this.eyes.compose(camera.position, turn, ONE); else this.eyes.copy(camera.matrixWorld);
    this.eyes.multiply(BACK).multiply(_sway).multiply(kit.toEye(smooth(this.aim), _shift));
    kit.place(this.eyes);
    const scope = kit.sight?.scope?.material as THREE.ShaderMaterial | undefined;
    if (scope) scope.uniforms.aspect.value = camera.aspect;
  }

  /** Where shots of the player leave the weapon in the picture. The world has another zoom
   * than the weapon, so the place moves to where both show the same. */
  muzzle(entity: EntityKey, out: THREE.Matrix4): boolean {
    const { kit, camera } = this;
    if (!kit?.ready || this.lookingAway || entity !== this.entity || !kit.muzzle(this.eyes, out)) return false;
    const less = camera.zoom / this.zoom;
    _place.setFromMatrixPosition(out).applyMatrix4(camera.matrixWorldInverse);
    out.setPosition(_place.set(_place.x * less, _place.y * less, _place.z).applyMatrix4(camera.matrixWorld));
    return true;
  }

  private walk(world: PlayerWorld, entity: EntityKey, flags: number, passed: number): void {
    const view = world.playerView(entity);
    if (!view) return;
    const { feet, run } = view, last = this.feet;
    let pace = run ? Math.hypot(run[0], run[2]) : 0;
    if (!run && last && passed > 0 && passed < JUMP) pace = Math.hypot(feet[0] - last[0], feet[2] - last[2]) / passed;
    if ((flags & POSE.onGround) === 0) pace = 0;
    if (passed > 0) this.feet = feet;
    this.pace += (pace - this.pace) * towards(passed, PACE_TIME);
    if (passed < JUMP) this.way += this.pace * passed;
    this.running += (Number((flags & POSE.sprinting) !== 0 && pace > WALK) - this.running) * towards(passed, RUN_TIME);
  }

  /** Take the thing that the player holds now, and get the others of the belt ready. True
   * when it shows at rest at once. */
  private take(row: EntityState, timeMs: number, jumped: boolean): boolean {
    if (this.seen?.row !== row) this.seen = this.look(row);
    const { key, others } = this.seen;
    const uid = row.components.heldItem?.itemUid ?? '';
    const other = uid !== this.uid;
    if (other) { this.uid = uid; this.drawnAt = jumped ? -Infinity : timeMs; }
    const kit = this.slots.get(key)?.kit ?? null;
    const fresh = kit !== this.kit || other || jumped, draws = timeMs - this.drawnAt < DRAWS * 1000;
    if (fresh) {
      kit?.begin(draws);
      this.kit = kit;
      if (draws) this.aim = 0;
    }
    this.supply(others);
    return fresh && !draws;
  }

  private look(row: EntityState): NonNullable<OwnView['seen']> {
    const { player, inventory, heldItem } = row.components;
    const chosen = player?.appearance ?? null, steamId = player?.steamId ?? '0';
    const worn = (inventory?.wear?.items ?? []).flatMap(({ shortname }) => shortname === null ? [] : [{ name: shortname, skin: '0' }]).sort((a, b) => a.name.localeCompare(b.name));
    const uid = heldItem?.itemUid;
    const belt = (inventory?.belt?.items ?? []).filter(item => item.shortname !== null).sort((a, b) => Number(b.uid === uid) - Number(a.uid === uid));
    const mods = this.figures.modsOn(row.entity);
    const looks = belt.map(({ shortname, skinId, uid: own }): KitLook => ({
      thing: { name: shortname ?? '', skin: skinId ?? '0', mods: mods.get(own ?? '') ?? [] }, worn, steamId,
      chosen: chosen && { packed: chosen.packed, extra: chosen.extra },
    }));
    const held = uid && uid !== '0' && belt[0]?.uid === uid;
    return { row, key: held ? JSON.stringify(looks[0]) : '', others: looks };
  }

  /** Load one kit after the other, the held one first, and drop those of other things. */
  private supply(looks: readonly KitLook[]): void {
    const wanted = new Map(looks.map(look => [JSON.stringify(look), look]));
    for (const [key, { kit }] of this.slots) {
      if (wanted.has(key) || kit === undefined) continue;
      if (kit && kit === this.kit) continue;
      kit?.dispose();
      this.slots.delete(key);
    }
    if (this.loading) return;
    for (const [key, look] of wanted) {
      if (this.slots.has(key)) continue;
      this.loading = true;
      const slot: Slot = { loading: ViewKit.load(this.files, look).catch((error: unknown) => {
        console.warn(`No first person for ${look.thing.name}:`, error);
        return null;
      }).then(kit => {
        this.loading = false;
        if (this.slots.get(key) !== slot) { kit?.dispose(); return; }
        slot.kit = kit;
        this.news = true;
        this.changed();
      }) };
      this.slots.set(key, slot);
      return;
    }
  }

  dispose(): void {
    this.leave();
    this.disposed = true;
  }
}
