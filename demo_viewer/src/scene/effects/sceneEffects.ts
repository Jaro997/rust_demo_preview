import * as THREE from 'three';
import type { GraphicsSettings } from '../../graphics.ts';
import { BROKEN } from '../../replay/effects.ts';
import { LOAD_PRIORITY } from '../loadQueue.ts';
import { mirror } from '../poses.ts';
import { chance } from './curves.ts';
import { Debris } from './debris.ts';
import { EffectPlayer, type EffectHandle, type ParticleLevel } from './effectPlayer.ts';
import { breakEffect, piecesOf, ruleOf, type EntityRule } from './entityRules.ts';
import { selectParts, type Selection } from './switches.ts';
import { Trail } from './trail.ts';
import { Tracers } from './tracers.ts';
import type { EffectSource } from './effectFiles.ts';
import type { CullView } from '../cullView.ts';
import type { AdvanceDelta, EffectEvent, EntityState, PoseEndpoint, SignalEvent, Snapshot, Vec3 } from '../../replay/types.ts';

/** What the effects need to know about the world. */
export interface EffectWorld {
  row(entity: string): EntityState | undefined;
  /** Place of an entity as it is drawn now, in the axes of the game. */
  nativePose(entity: string): THREE.Matrix4 | undefined;
  childrenOf(entity: string): Iterable<string>;
  /** Eyes and view direction of a player in renderer space. */
  playerView(entity: string): { readonly eye: Vec3; readonly direction: Vec3 | null } | null;
}

/** Shows where the muzzle of a player's weapon is: writes the place in renderer space,
 * with +z along the barrel. False when the player has no figure now. */
export interface MuzzleSource {
  muzzle(player: string, out: THREE.Matrix4): boolean;
  /** The same for the thing in the hands, with the axes of its prefab, mirrored. */
  heldPlace(player: string, out: THREE.Matrix4): boolean;
}

/** Pixels of the picture, along each side, for one of large smoke. With `half`, smoke
 * that is blurred enough gets even fewer, which looks the same. */
export const SMOKE_SHARES = { full: 1, half: 2, quarter: 4 } as const;
export type SmokeResolution = keyof typeof SMOKE_SHARES;
/** The sharpness of large smoke for each level of the particles. */
export const SMOKE_LEVELS: Readonly<Record<ParticleLevel, SmokeResolution>> = { low: 'quarter', medium: 'half', high: 'half', ultra: 'full' };

/** How many effects show: none, only explosions and other large ones, or all. */
export type EffectAmount = GraphicsSettings['effects'];

const ATTACK = 0;
/** Falling pieces of a broken entity that leave dust. */
const PIECES = 8;
/** Effect prefabs that are the flash and the smoke of a shot. */
const FLASH = /^assets\/prefabs\/weapons\/.*attack[^/]*\.prefab$/;
const LARGE = /explosion|rocket|fireball|smoke_signal|smokegrenade/;
/** Effects that a projectile leaves where it lands. */
const LANDED = /impacts\/(bullet|additive)\//;
/** A shot has one signal or one effect. If a demo has both, they are this close. */
const SAME_SHOT_MS = 60;
/** An effect without a name waits this long for its file, which has the name. */
const NAME_WAIT_MS = 15_000;
/** A signal waits this long for the file of its weapon. */
const SIGNAL_WAIT_MS = 400;
/** The dust of a rotor shows below this height in metres. The game has the number in its
 * code, so this is a guess. */
const WASH_HEIGHT = 15;
const SILENCER = /silencer/, BRAKE = /muzzlebrake|muzzleboost/;
/** Effects that a raid needs at once, so they load early. */
const COMMON = [
  'weapons/rocketlauncher/effects/rocket_explosion', 'weapons/rocketlauncher/effects/rocket_explosion_incendiary', 'tools/c4/effects/c4_explosion',
  'weapons/satchelcharge/effects/satchel-charge-explosion', 'weapons/f1 grenade/effects/f1grenade_explosion', 'weapons/ak47u/effects/attack',
  'ammo/rifle/riflebullet', 'ammo/rifle/riflebullet_fire', 'ammo/pistol/pistolbullet', 'ammo/rocket/rocket_basic', 'ammo/rocket/rocket_hv',
].map(path => `assets/prefabs/${path}.prefab`).concat([
  'impacts/bullet/metal/metal1', 'impacts/bullet/wood/wood1', 'impacts/bullet/rock/bullet_impact_rock', 'impacts/bullet/flesh/fleshbloodimpact',
  'impacts/additive/fire', 'building/stone_gib', 'building/metal_sheet_gib', 'build/frame_place',
].map(path => `assets/bundled/prefabs/fx/${path}.prefab`));

/** Key of a selection without any part. */
const NOTHING = '|';

const _x = new THREE.Vector3();
const _y = new THREE.Vector3();
const _z = new THREE.Vector3();
const _place = new THREE.Vector3();
const _guess = new THREE.Matrix4();
const _turn = new THREE.Quaternion();
const _one = new THREE.Vector3(1, 1, 1);
const _up = new THREE.Vector3(0, 1, 0);

/** Place in renderer space at `from` with +z along `direction`. */
function facing(from: THREE.Vector3, direction: THREE.Vector3, out: THREE.Matrix4): void {
  _z.copy(direction).normalize();
  _x.crossVectors(_up, _z);
  if (_x.lengthSq() < 1e-6) _x.set(1, 0, 0);
  _y.crossVectors(_z, _x.normalize());
  out.makeBasis(_x, _y, _z).setPosition(from);
}

interface Source {
  readonly rule: EntityRule;
  readonly trail: Trail | null;
  handle: EffectHandle | null;
  wash: EffectHandle | null;
  /** What shows, for an entity with parts. */
  key: string;
}

/** Plays what the demo and the state of its entities say. */
export class SceneEffects {
  readonly player: EffectPlayer;
  readonly debris: Debris;
  private readonly tracers: Tracers;
  private world?: EffectWorld;
  private muzzles?: MuzzleSource;
  private readonly names: (prefabId: number) => string | null;
  private readonly ground: (x: number, z: number) => number | null;
  /** Entities that play by themselves. */
  private readonly sources = new Map<string, Source>();
  /** Players by their Steam number. */
  private readonly people = new Map<string, string>();
  /** Entities whose file has not arrived, with the time since when they are as they are. */
  private readonly waiting = new Map<string, { readonly tMs: number; readonly old: boolean }>();
  private signals: SignalEvent[] = [];
  /** Effects that the demo gives only by number, with the events of the same step. */
  private nameless: { readonly event: EffectEvent; readonly others: readonly EffectEvent[] }[] = [];
  /** Shots that already have a flash: the player and the time. */
  private shots: { readonly player: string; readonly tMs: number }[] = [];
  private amount: EffectAmount = 'all';
  private pieces = true;
  private clock = 0;
  private lastSeq = -1;

  /** `ground` is the height of the land in renderer space, and `names` the last part
   * of the path of an entity prefab. */
  constructor(game: EffectSource, names: (prefabId: number) => string | null, upload: (texture: THREE.Texture) => Promise<void> | undefined, changed: () => void, ground: (x: number, z: number) => number | null) {
    this.names = names;
    this.ground = ground;
    this.player = new EffectPlayer(game, upload, changed, ground);
    this.debris = new Debris(game, upload, changed);
    this.player.root.add(this.debris.root);
    this.tracers = new Tracers(this.player.files, ground);
    this.player.extra = (draw, solids, eye) => { this.tracers.draw(this.clock, draw, solids, eye); };
  }

  /** Load what most raids need. */
  prepare(): void {
    if (this.amount === 'none') return;
    for (const name of COMMON) if (this.amount === 'all' || LARGE.test(name)) this.player.prepare(name, LOAD_PRIORITY.common);
  }

  setWorld(world: EffectWorld | undefined): void {
    this.world = world;
    this.clear();
  }

  setMuzzles(muzzles: MuzzleSource | undefined): void { this.muzzles = muzzles; }

  /** How sharp large smoke is. The caller draws anew. */
  setSmoke(resolution: SmokeResolution): void { this.player.draw.smokeShare = SMOKE_SHARES[resolution]; }

  /** How many particles show. */
  setParticles(level: ParticleLevel): void { this.player.setParticles(level); }

  /** Without pieces a broken wall is gone at once. */
  setPieces(show: boolean): void {
    this.pieces = show;
    if (!show) this.debris.clear();
  }

  /** Returns true when the state must come again, because more can show now. */
  setAmount(amount: EffectAmount): boolean {
    if (amount === this.amount) return false;
    this.amount = amount;
    this.clear();
    return amount !== 'none';
  }

  private clear(): void {
    this.player.clear();
    this.debris.clear();
    this.tracers.clear();
    this.sources.clear();
    this.waiting.clear();
    this.people.clear();
    this.signals = [];
    this.nameless = [];
    this.shots = [];
    this.lastSeq = -1;
  }

  /** A jump in time, or the first state of a replay. */
  setSnapshot(snapshot: Snapshot): void {
    this.clear();
    this.clock = snapshot.tMs;
    if (this.amount === 'none') return;
    const moves = new Map(snapshot.endpoints.map(endpoint => [endpoint.entity, endpoint]));
    for (const row of snapshot.entities) this.see(row, snapshot.tMs, moves.get(row.entity), true);
    this.addSignals(snapshot.signals);
    this.addEvents(snapshot.effects ?? []);
  }

  /** The changes of a step. The world has them already, drawn at `poseMs`. */
  applyDelta(delta: AdvanceDelta, poseMs: number): void {
    this.clock = poseMs;
    if (this.amount === 'none') return;
    for (const entity of delta.removed) this.lose(entity, delta.tMs);
    for (const row of delta.changed) this.see(row, delta.tMs, undefined, false);
    this.addSignals(delta.signals);
    this.addEvents(delta.effects ?? []);
  }

  /** Time of the last picture. */
  get time(): number { return this.clock; }

  movePoses(poseMs: number): void { this.clock = poseMs; }

  private nameOf(row: EntityState | undefined): string {
    const id = row?.components.network.prefabId;
    return typeof id === 'number' ? this.names(id) ?? '' : '';
  }

  private see(row: EntityState, tMs: number, move: PoseEndpoint | undefined, old: boolean): void {
    const { entity, components } = row, steamId = components.player?.steamId;
    if (steamId) this.people.set(steamId, entity);
    let source = this.sources.get(entity);
    if (!source) {
      const rule = ruleOf(this.nameOf(row));
      if (!rule || (this.amount === 'large' && !rule.large)) return;
      this.sources.set(entity, source = { rule, trail: rule.flies || rule.speed ? new Trail() : null, handle: null, wash: null, key: NOTHING });
      if (move) source.trail?.seed(move);
    }
    const { rule } = source, active = rule.when(row);
    if (rule.wash) this.blow(row, source, tMs, old);
    if (rule.parts) {
      this.choose(row, source, active, tMs, old);
      return;
    }
    if (active && !source.handle) source.handle = this.start(row, source, tMs - (old ? rule.age * 1000 : 0), old);
    else if (!active && source.handle) {
      source.handle.stop(tMs);
      source.handle = null;
    }
  }

  /** Show the parts that belong to the state of an entity, and end the others. */
  private choose(row: EntityState, source: Source, active: boolean, tMs: number, old: boolean): void {
    const { entity, components } = row, id = components.network.prefabId;
    let parts: Selection | null = null;
    if (active) {
      const effect = this.player.files.get(String(id), LOAD_PRIORITY.shown);
      if (effect === undefined) {
        if (!this.waiting.has(entity)) this.waiting.set(entity, { tMs, old });
        return;
      }
      const health = components.combat?.health, whole = effect?.file.health;
      if (effect) parts = selectParts(effect.file, components.flags?.entity ?? 0, source.rule.parts!(row, typeof health === 'number' && whole ? health / whole : 1));
    }
    this.waiting.delete(entity);
    const key = parts?.key ?? NOTHING;
    if (key === source.key) return;
    source.key = key;
    source.handle?.stop(tMs);
    source.handle = parts && key !== NOTHING ? this.start(row, source, tMs - (old ? source.rule.age * 1000 : 0), old, parts) : null;
  }

  /** Try again for entities whose file was missing. */
  private chooseLate(): void {
    for (const [entity, { tMs, old }] of [...this.waiting]) {
      const row = this.world?.row(entity), source = this.sources.get(entity);
      if (row && source) this.choose(row, source, source.rule.when(row), tMs, old);
      else this.waiting.delete(entity);
    }
  }

  /** Dust on the ground below a rotor. */
  private blow(row: EntityState, source: Source, tMs: number, old: boolean): void {
    const wash = source.rule.wash!, { entity } = row, id = row.components.network.prefabId, on = wash.when(row);
    if (on === (source.wash !== null) || typeof id !== 'number') return;
    source.wash?.stop(tMs);
    source.wash = !on ? null : this.player.play(id, {
      tMs: tMs - (old ? source.rule.age * 1000 : 0), seed: Number.parseInt(entity, 10) % 1e9, now: true, only: wash.systems, underway: old,
      place: out => {
        const pose = this.world?.nativePose(entity);
        if (!pose) return false;
        const [x, y, z] = pose.elements.slice(12, 15), ground = this.ground(-x, z);
        // Over water the game has another effect, which the demo does not name.
        if (ground === null || ground < 0 || y - ground > WASH_HEIGHT) return false;
        out.makeTranslation(-x, ground + wash.lift, z);
        return true;
      },
    });
  }

  private lose(entity: string, tMs: number): void {
    const source = this.sources.get(entity);
    source?.handle?.stop(tMs);
    source?.wash?.stop(tMs);
    this.sources.delete(entity);
    this.waiting.delete(entity);
  }

  private start(row: EntityState, { rule, trail }: Source, tMs: number, underway: boolean, parts?: Selection): EffectHandle | null {
    const { entity } = row, id = row.components.network.prefabId;
    if (typeof id !== 'number') return null;
    const seed = Math.floor(chance(id, Number.parseInt(entity, 10) % 1e9) * 2 ** 30);
    const place = (out: THREE.Matrix4, at: number): boolean => {
      const pose = this.world?.nativePose(entity);
      if (trail) {
        if (pose) trail.add(this.clock, pose);
        if (!trail.at(at, out)) return false;
        if (rule.speed && trail.speed < rule.speed) return false;
        mirror(out);
        return true;
      }
      if (!pose) return false;
      mirror(out.copy(pose));
      return true;
    };
    if (rule.held) {
      const player = row.components.parent?.entity ?? null;
      if (player !== null && this.world?.row(player)?.components.player) return this.player.play(id, {
        tMs, seed, underway, parts, now: true, place: out => this.inHand(player, out),
        guess: () => this.muzzles !== undefined && !this.muzzles.heldPlace(player, _guess),
      });
    }
    const only = { ...parts && { parts }, ...rule.only && { only: rule.only }, trail: trail !== null, now: trail === null };
    if (!rule.link) return this.player.play(id, { tMs, seed, place, underway, ...only });
    // The smoke stands upright, whichever way the grenade lies.
    const upright = (out: THREE.Matrix4, at: number): boolean => {
      if (!place(out, at)) return false;
      out.compose(_place.setFromMatrixPosition(out), _turn.identity(), _one);
      return true;
    };
    return this.player.play({ prefab: String(id), link: rule.link }, { tMs, seed, place: upright, underway, now: trail === null });
  }

  private addEvents(events: readonly EffectEvent[]): void {
    for (const event of events) {
      if (event.seq <= this.lastSeq) continue;
      this.lastSeq = event.seq;
      if (event.type === 1) {
        if (this.amount === 'all') this.tracers.add(event);
      } else if (event.type === BROKEN) this.shatter(event);
      else if (event.type === 0) {
        if (event.prefab === null) this.nameless.push({ event, others: events });
        else this.playEvent(event, event.prefab, events);
      }
    }
    if (this.nameless.length) this.findNames();
  }

  private findNames(): void {
    this.nameless = this.nameless.filter(({ event, others }) => {
      const effect = this.player.files.get(String(event.prefabId), LOAD_PRIORITY.shown);
      if (effect === undefined) return this.clock - event.tMs < NAME_WAIT_MS;
      if (effect) this.playEvent(event, effect.file.path ?? String(event.prefabId), others);
      return false;
    });
  }

  private shatter({ prefabId, position, normal, ahead, number, seq, tMs }: EffectEvent): void {
    if (!position || this.amount !== 'all' || !this.pieces) return;
    const name = this.names(prefabId) ?? '', effect = breakEffect(name, number), pieces = piecesOf(name, number);
    const [x, y, z] = position, ground = this.ground(-x, z) ?? -Infinity;
    if (pieces && normal && ahead) {
      this.debris.add({ name: `broken/${prefabId}${pieces.ending}`, tMs, seed: seq, position, up: normal, ahead, floor: Math.max(y - pieces.below, ground) });
    }
    if (!effect) return;
    // The dust comes from pieces that fall. The demo has only the entity, so the way of
    // the pieces is a guess.
    for (let piece = 0; piece < PIECES; piece++) {
      const seed = seq * 16 + piece, part = (salt: number): number => chance(seed, salt), side = (salt: number): number => (part(salt) - 0.5) * 2;
      const high = y + effect.height * (piece + part(1)) / PIECES, low = Math.min(high, Math.max(y - effect.below, ground));
      const from = [x + side(2) * 1.2, z + side(3) * 1.2], speed = [side(4) * 1.5, side(5) * 1.5];
      this.player.play(effect.prefab, {
        tMs, seed,
        place: (out, at) => {
          const time = Math.max(0, at - tMs) / 1000, moved = Math.min(time, Math.sqrt((high - low) / 4.9) + 0.15);
          out.makeTranslation(-(from[0] + speed[0] * moved), Math.max(low, high - 4.9 * time * time), from[1] + speed[1] * moved);
          return true;
        },
      });
    }
  }

  private playEvent(event: EffectEvent, name: string, others: readonly EffectEvent[]): void {
    const { position, normal, tMs, seq, entity, local } = event;
    if (LANDED.test(name) && position) this.tracers.hit(tMs, position, event.sourceSteamId);
    if (this.amount === 'large' && !LARGE.test(name)) return;
    if (FLASH.test(name)) {
      this.flashOf(event, name, others);
      return;
    }
    const row = entity === null ? undefined : this.world?.row(entity);
    // What sits on a wall stays there; what sits on a player or a car goes with it.
    if (entity !== null && local && row && !row.components.building && !/\/decals\//.test(name)) {
      const normalOf = local.normal ? _z.fromArray(local.normal) : _z.copy(_up);
      if (normalOf.lengthSq() < 1e-6) normalOf.copy(_up);
      const inside = new THREE.Matrix4().compose(_place.fromArray(local.position), _turn.setFromUnitVectors(_up, normalOf.normalize()), _one);
      this.player.play(name, {
        tMs, seed: seq, now: true,
        place: out => {
          const pose = this.world?.nativePose(entity);
          if (!pose) return false;
          mirror(out.multiplyMatrices(pose, inside));
          return true;
        },
      });
      return;
    }
    if (!position) return;
    const flat = normal && Math.hypot(...normal) > 0.5 ? normal : null;
    this.player.play(name, {
      tMs, seed: seq, at: { position, normal },
      surface: flat && { x: flat[0], y: flat[1], z: flat[2], at: flat[0] * position[0] + flat[1] * position[1] + flat[2] * position[2] },
    });
  }

  /** The flash of a shot that the demo has as an effect. */
  private flashOf({ position, sourceSteamId, source, tMs, seq }: EffectEvent, prefab: string, others: readonly EffectEvent[]): void {
    const shooter = source ?? (sourceSteamId === null ? null : this.people.get(sourceSteamId) ?? null);
    if (shooter !== null && this.shots.some(shot => shot.player === shooter && Math.abs(shot.tMs - tMs) < SAME_SHOT_MS)) return;
    // The effect has no direction. The bullet that flies away at the same moment has.
    const bullet = position && others.find(other => other.type === 1 && other.position && other.normal && Math.abs(other.tMs - tMs) < SAME_SHOT_MS && Math.hypot(...other.position.map((value, i) => value - position[i])) < 2.5);
    const way = bullet?.normal ? new THREE.Vector3(-bullet.normal[0], bullet.normal[1], bullet.normal[2]) : null;
    const from = position && new THREE.Vector3(-position[0], position[1], position[2]);
    this.player.play(prefab, { tMs, seed: seq, now: true, place: out => this.barrel(shooter, from, way, out), guess: () => this.guessed(shooter) });
  }

  /** True when the figure of the shooter was not there for the last `barrel`. It can
   * still come, for example after a jump in time. */
  private guessed(shooter: string | null): boolean { return shooter !== null && this.muzzles !== undefined && !this.muzzles.muzzle(shooter, _guess); }

  /** Where the barrel of a shooter is, as well as the page knows it. */
  private barrel(shooter: string | null, from: THREE.Vector3 | null, way: THREE.Vector3 | null, out: THREE.Matrix4): boolean {
    if (shooter !== null && this.muzzles?.muzzle(shooter, out)) return true;
    const view = shooter === null ? null : this.world?.playerView(shooter);
    // The game plays an effect without a direction as its prefab stands.
    const direction = way ?? (view?.direction ? _z.fromArray(view.direction) : from ? _z.set(0, 0, 1) : null);
    if (!direction) return false;
    const start = from ?? (view ? _place.fromArray(view.eye).addScaledVector(direction, 0.7).addScaledVector(_up, -0.12) : null);
    if (!start) return false;
    facing(start.clone(), direction.clone(), out);
    return true;
  }

  /** Where the thing in the hands of a player is. */
  private inHand(player: string, out: THREE.Matrix4): boolean {
    if (this.muzzles?.heldPlace(player, out)) return true;
    // Without a figure it is about where the right hand would be.
    const view = this.world?.playerView(player);
    if (!view) return false;
    _z.fromArray(view.direction ?? [0, 0, 1]).setY(0);
    if (_z.lengthSq() < 1e-6) _z.set(0, 0, 1);
    _x.crossVectors(_up, _z.normalize());
    out.makeTranslation(_place.fromArray(view.eye).addScaledVector(_z, 0.45).addScaledVector(_x, -0.25).addScaledVector(_up, -0.2));
    return true;
  }

  private addSignals(signals: readonly SignalEvent[]): void {
    for (const signal of signals) if (signal.signal === ATTACK) {
      this.signals.push(signal);
      if (signal.player !== null) this.shots.push({ player: signal.player, tMs: signal.tMs });
    }
    this.shots = this.shots.filter(shot => this.clock - shot.tMs < 2000);
    if (this.amount === 'all') this.fire();
    else this.signals = [];
  }

  /** Give each shot its flash as soon as the file of its weapon is there. */
  private fire(): void {
    this.signals = this.signals.filter(signal => {
      const row = this.world?.row(signal.entity), id = row?.components.network.prefabId;
      if (typeof id !== 'number') return false;
      const weapon = this.player.files.get(String(id), LOAD_PRIORITY.shown);
      if (weapon === undefined) return this.clock - signal.tMs < SIGNAL_WAIT_MS;
      const links = weapon?.file.links;
      if (!links) return false;
      const mods = [...this.world?.childrenOf(signal.entity) ?? []].map(child => this.nameOf(this.world?.row(child)));
      const prefab = (mods.some(mod => SILENCER.test(mod)) && links.silencedAttack) || (mods.some(mod => BRAKE.test(mod)) && links.muzzleBrakeAttack) || links.attackFX;
      if (!prefab) return false;
      const { muzzle } = weapon.file, { player, entity } = signal, inside = new THREE.Matrix4();
      if (muzzle) {
        const a = muzzle.axes, [x, y, z] = muzzle.position;
        inside.set(a[0], a[3], a[6], x, a[1], a[4], a[7], y, a[2], a[5], a[8], z, 0, 0, 0, 1);
      }
      this.player.play(prefab, {
        tMs: signal.tMs, seed: signal.seq, now: true, guess: () => this.guessed(player),
        place: out => {
          if (player !== null) return this.barrel(player, null, null, out);
          const pose = this.world?.nativePose(entity);
          if (!pose) return false;
          mirror(out.multiplyMatrices(pose, inside));
          return true;
        },
      });
      return false;
    });
  }

  /** Bring everything to the drawn time. Returns true when the picture changes. */
  update(camera: THREE.PerspectiveCamera, view: CullView, moved: boolean): boolean {
    const pieces = this.debris.update(this.clock, view, moved);
    if (this.amount === 'none') return this.player.update(this.clock, camera, view, false) || pieces;
    if (this.signals.length) this.fire();
    if (this.nameless.length) this.findNames();
    if (this.waiting.size) this.chooseLate();
    this.tracers.step(this.clock);
    return this.player.update(this.clock, camera, view, moved, this.tracers.active > 0) || pieces;
  }

  /** Something of every kind that is drawn, so its shaders can be made early. */
  samples(): THREE.Group { return this.player.samples().add(this.debris.sample()); }

  dispose(): void {
    this.player.dispose();
    this.debris.dispose();
  }
}
