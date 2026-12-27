import type { EntityKey, EntityState, Vec3 } from '../replay/types.ts';
import type { Buildings } from './buildings.ts';
import { FOOT_TIMES, strideAt, type Foot, type GaitName, type Stride } from './gait.ts';
import type { PrefabPlayer } from './prefabPlayer.ts';
import { textSeed } from './random.ts';
import { Rocks } from './rocks.ts';
import { Splashes } from './splashes.ts';
import type { GroundSurface } from './surface.ts';
import type { SoundWorld, StepForce } from './types.ts';

/** Bits of the recorded model state. */
const DUCKED = 1, JUMPED = 2, ON_GROUND = 4, SLEEPING = 8, ON_LADDER = 32, AIMING = 128, MOUNTED = 512, RELAXED = 1024, CRAWLING = 4096;
/** Steps are heard up to here; the longest template of a step ends at 70 m. */
const REACH = 72;
/** Seconds over which the speed is smoothed, as in the drawn figures. */
const SMOOTH = 0.09;
/** Faster than this, in metres per second, a player was moved. */
const TELEPORT = 45;
/** Speed in metres per second from which a step is hard: the middle between the game's
 * jog of 2.8 and sprint of 5.5. An estimate, because the rule is not in the files. */
export const HARD = 4.15;
/** Slower than this a player stands. */
const STILL = 0.3;
/** Shortest time in the air, in seconds, after which a landing is heard. */
const AIR = 0.25;
/** A water level, from 0 to 1, in which feet splash, and one in which a player swims. */
const WET = 0.02, SWIM = 0.65;
/** Feet this far above the ground stand on something else. */
const OFF_GROUND = 0.5;
/** Feet this far below the ground are in a cave or a tunnel. */
const DEEP = 1.5;
/** Steps are found this far ahead, in milliseconds, so that they start in time also when
 * a picture takes longer. */
export const LEAD_MS = 70;
/** A movement that changes can put a foot down again. Steps are at least this far apart. */
const APART_MS = 120;
/** Effects of the steps below this folder: kind, footwear, and material. */
const FOLDER = 'footstep';

export type Gait = 'walk' | 'crouch' | 'jog' | 'sprint' | 'swim';

/** Who else can tell when a foot comes down, for example the drawn figures. */
export interface StepSink {
  /** A foot of a player touches the ground at a time of the replay. */
  step(entity: EntityKey, foot: Foot, gait: Gait, tMs: number): void;
  /** Whether the caller reports the steps of this player. */
  drive(entity: EntityKey, on: boolean): void;
}

interface Walker {
  readonly seed: number;
  /** Place at the last picture, in renderer space. */
  readonly place: Vec3;
  readonly speed: Vec3;
  timeMs: number;
  /** Progress of the cycle from 0 to 1, `LEAD_MS` ahead of the picture. */
  phase: number;
  flags: number;
  airMs: number;
  /** Time of the last step. */
  stepMs: number;
  steps: number;
  shoes: string;
  /** Clothes from which `shoes` was found. */
  wear: unknown;
}

/** The game's steps: what a player wears on the feet, what is under them, and when a
 * foot of the movement that shows comes down. */
export class Footsteps implements StepSink {
  /** Off when the drawn figures call `step` themselves. */
  timed = true;
  private readonly walkers = new Map<EntityKey, Walker>();
  private readonly driven = new Set<EntityKey>();
  private readonly splashes: Splashes;
  private readonly rocks: Rocks;
  private readonly stride: Stride = { seconds: 1, clip: null, share: 0 };
  private readonly world: SoundWorld;
  private readonly player: PrefabPlayer;
  private readonly buildings: Buildings;
  private readonly surfaces: Readonly<Record<string, readonly string[]>>;
  private readonly shoes: Readonly<Record<string, string>>;
  private surface: GroundSurface | null = null;
  /** Counts for tests and measurements. */
  readonly log: { entity: EntityKey; foot: Foot | 'jump' | 'land'; gait: Gait; tMs: number; surface: string; shoes: string }[] = [];
  logging = false;

  constructor(world: SoundWorld, player: PrefabPlayer, buildings: Buildings, surfaces: Readonly<Record<string, readonly string[]>>, shoes: Readonly<Record<string, string>>) {
    this.world = world;
    this.player = player;
    this.buildings = buildings;
    this.surfaces = surfaces;
    this.shoes = shoes;
    this.splashes = new Splashes(player);
    this.rocks = new Rocks(world);
  }

  setGround(surface: GroundSurface | null): void { this.surface = surface; }

  clear(): void { this.walkers.clear(); this.splashes.clear(); }

  remove(entity: EntityKey): void { this.walkers.delete(entity); this.driven.delete(entity); this.splashes.remove(entity); }

  /** Follow all players near the listener to a time of the replay. */
  update(poseMs: number): void {
    const { pool } = this.player;
    for (const { entity, position } of this.world.players) {
      if (!position || pool.distance(position) > REACH) { if (this.walkers.delete(entity)) this.splashes.remove(entity); continue; }
      const row = this.world.row(entity);
      if (row) this.follow(entity, row, position, poseMs);
    }
  }

  private follow(entity: EntityKey, row: EntityState, position: Readonly<Vec3>, poseMs: number): void {
    const state = row.components.modelState;
    const flags = state?.flags ?? ON_GROUND;
    const walker = this.walkers.get(entity);
    const seconds = walker ? (poseMs - walker.timeMs) / 1000 : 0;
    if (!walker || seconds < 0 || seconds > 1) {
      this.walkers.set(entity, { seed: textSeed(entity), place: [...position], speed: [0, 0, 0], timeMs: poseMs, phase: 0, flags, airMs: 0, stepMs: -Infinity, steps: 0, shoes: 'barefoot', wear: null });
      return;
    }
    if (seconds === 0) return;
    const { place, speed } = walker;
    const share = 1 - Math.exp(-seconds / SMOOTH);
    const run = this.world.run?.(entity);
    let jump = 0;
    for (let k = 0; k < 3; k++) {
      const moved = position[k] - place[k];
      jump = Math.max(jump, Math.abs(moved));
      speed[k] += ((run ? run[k] : moved / seconds) - speed[k]) * share;
      place[k] = position[k];
    }
    walker.timeMs = poseMs;
    if (jump > TELEPORT * seconds + 1) speed.fill(0);
    const before = walker.flags;
    walker.flags = flags;
    if ((flags & (MOUNTED | SLEEPING)) !== 0) { walker.airMs = 0; return; }
    if (((flags ^ before) & AIMING) !== 0) this.aim(entity, row, (flags & AIMING) !== 0, poseMs);
    const water = state?.waterLevel ?? 0;
    const swims = water >= SWIM;
    this.splashes.update(entity, water, place, speed, poseMs, walker.seed, this.world.eyesOf === entity);
    this.leaveGround(entity, walker, before, swims, seconds, poseMs);
    // The third-person movements on a ladder and on all fours have no step events.
    if (!this.timed || this.driven.has(entity) || (flags & (ON_LADDER | CRAWLING)) !== 0 || (!swims && (flags & ON_GROUND) === 0)) return;
    const pace = Math.hypot(speed[0], speed[2]);
    if (pace < STILL && !swims) { walker.phase = 0; return; }
    // The movements for crouching have no step events either: a crouched player is silent.
    if ((flags & DUCKED) !== 0 && !swims) return;
    const heading = this.world.heading(entity), sin = Math.sin(heading), cos = Math.cos(heading);
    const forward = speed[0] * sin + speed[2] * cos, right = -speed[0] * cos + speed[2] * sin;
    const gait: GaitName = swims ? 'swim' : (flags & RELAXED) !== 0 ? 'relaxed' : 'jog';
    const { seconds: cycle, clip, share: moving } = strideAt(gait, forward, right, this.stride);
    const from = walker.phase, to = from + seconds / cycle;
    walker.phase = to % 1;
    if (!clip || moving < 0.5) return;
    const { seconds: length, downs } = FOOT_TIMES[clip];
    for (const [at, foot] of downs) {
      const down = at / length;
      const passed = down >= from && down < to ? down - from : down + 1 >= from && down + 1 < to ? down + 1 - from : -1;
      if (passed < 0) continue;
      this.step(entity, foot, swims ? 'swim' : gait === 'relaxed' ? 'walk' : pace >= HARD ? 'sprint' : 'jog', poseMs + LEAD_MS - (seconds - passed * cycle) * 1000);
    }
  }

  private leaveGround(entity: EntityKey, walker: Walker, before: number, swims: boolean, seconds: number, poseMs: number): void {
    const { flags } = walker;
    const free = swims || (flags & ON_LADDER) !== 0;
    if ((flags & JUMPED) !== 0 && (before & JUMPED) === 0 && !free) this.sound(entity, walker, 'jump', 'jog', poseMs);
    if ((flags & ON_GROUND) === 0 && !free) { walker.airMs += seconds * 1000; return; }
    if (walker.airMs > AIR * 1000 && !free) this.sound(entity, walker, 'land', walker.airMs > 1000 ? 'sprint' : 'jog', poseMs);
    walker.airMs = 0;
  }

  /** Raising and lowering the sights. */
  private aim(entity: EntityKey, row: EntityState, up: boolean, tMs: number): void {
    const weapon = this.weaponOf(row);
    const place = this.world.place(entity);
    if (!weapon || !place || this.player.pool.distance(place) > 6) return;
    const sounds = this.player.files.prefab(weapon);
    if (sounds) this.player.field(sounds, up ? 'thirdPersonAimSound' : 'thirdPersonAimEndSound', { tMs, place: [place[0], place[1] + 1.4, place[2]], seed: textSeed(entity) + Math.round(tMs), own: this.world.eyesOf === entity });
  }

  /** Prefab of the weapon in the hands of a player. The weapons module sets this. */
  weaponOf: (row: EntityState) => string | null = () => null;

  step(entity: EntityKey, foot: Foot, gait: Gait, tMs: number): void {
    const walker = this.walkers.get(entity);
    if (!walker || Math.abs(tMs - walker.stepMs) < APART_MS) return;
    walker.stepMs = tMs;
    this.sound(entity, walker, foot, gait, tMs);
  }

  /** Say whether the figures of the scene call `step` for this player. It holds until the
   * player is gone, also over a seek. */
  drive(entity: EntityKey, on = true): void {
    if (on) this.driven.add(entity);
    else this.driven.delete(entity);
  }

  private sound(entity: EntityKey, walker: Walker, part: Foot | 'jump' | 'land', gait: Gait, tMs: number): void {
    const row = this.world.row(entity);
    if (!row) return;
    const surface = this.surfaceOf(walker.place, row, gait);
    const shoes = this.shoesOf(walker, row);
    const kind = part === 'jump' ? 'jump-start' : part === 'land' ? 'jump-land' : FOLDER;
    const prefab = this.effect(kind, shoes, surface);
    if (this.logging) this.log.push({ entity, foot: part, gait, tMs, surface, shoes });
    if (!prefab) return;
    const force: StepForce = gait === 'sprint' ? 'hard' : gait === 'jog' ? 'medium' : 'light';
    this.player.effect(prefab, { tMs, place: walker.place, seed: walker.seed + Math.imul(++walker.steps, 7919) + Math.round(tMs), force, own: this.world.eyesOf === entity });
  }

  /** The effect of a kind, with bare feet and the general material where one is missing. */
  private effect(kind: string, shoes: string, surface: string): string | null {
    const find = (worn: string, material: string): string | undefined => this.surfaces[`${kind}/${worn}/${material}`]?.[0];
    return find(shoes, surface) ?? find('barefoot', surface) ?? find(shoes, 'generic') ?? find(shoes, 'concrete') ?? null;
  }

  /** Load the names of the steps of the most frequent grounds ahead. Their recordings are
   * many, and one loads in less than the lead of a step. */
  prepare(): void {
    for (const shoes of ['boots', 'rubberboots', 'barefoot']) for (const surface of ['metal', 'concrete', 'wood', 'rock', 'gravel', 'grass', 'dirt', 'sand', 'snow', 'forest']) {
      const prefab = this.effect(FOLDER, shoes, surface);
      if (prefab) this.player.files.prefab(prefab);
    }
  }

  private surfaceOf(place: Readonly<Vec3>, row: EntityState, gait: Gait): string {
    const x = -place[0], [, y, z] = place;
    if (gait === 'swim' || (row.components.modelState?.waterLevel ?? 0) > WET) return 'water';
    const block = this.buildings.under(x, y, z);
    if (block) return block;
    // Boats and vehicles carry their players along.
    const carrier = row.components.parent?.entity;
    if (carrier) return this.carrierMaterial(carrier);
    const ground = this.world.groundAt(place[0], z);
    // Neither a building nor the ground: a rock, or else most often a monument, whose
    // floors are concrete.
    if (ground !== null && y - ground > OFF_GROUND) return this.rocks.at(x, z) ?? 'concrete';
    if (ground !== null && ground - y > DEEP) return this.rocks.at(x, z, true) ?? 'concrete';
    if (!this.surface) return 'concrete';
    return this.surface.at(x, z);
  }

  /** What the thing under a player is made of. The hulls of the boats that players
   * build have no material of their own here; their decks are wood. */
  private carrierMaterial(entity: EntityKey): string {
    const id = this.world.row(entity)?.components.network.prefabId;
    const materials = id === undefined || id === null ? null : this.player.files.prefab(`#${id}`)?.materials;
    return materials?.find(material => this.surfaces[`${FOLDER}/boots/${material}`]) ?? 'wood';
  }

  private shoesOf(walker: Walker, row: EntityState): string {
    const wear = row.components.inventory?.wear;
    if (wear === walker.wear) return walker.shoes;
    walker.wear = wear;
    walker.shoes = 'barefoot';
    for (const item of wear?.items ?? []) {
      const shoes = item.shortname ? this.shoes[item.shortname] : undefined;
      if (shoes) walker.shoes = shoes;
    }
    return walker.shoes;
  }
}
