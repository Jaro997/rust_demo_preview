import type { EffectEvent, EntityKey, EntityState, SignalEvent, Vec3 } from '../replay/types.ts';
import type { Buildings } from './buildings.ts';
import { wallBetween } from './buildings.ts';
import type { Agenda } from './clock.ts';
import type { EffectUse, PrefabPlayer } from './prefabPlayer.ts';
import type { PrefabSounds, SoundWorld } from './types.ts';
import type { Voice } from './voicePool.ts';

/** Numbers of `BaseEntity.Signal` in the game. */
const ATTACK = 0, ALTERNATE = 1, RELOAD = 3, DEPLOY = 4, THROW = 10, IMPACT = 13;
/** Those that start a movement of the hands. */
const MOVEMENTS = new Set([ATTACK, ALTERNATE, RELOAD, DEPLOY, THROW]);
const AIMING = 128;
/** Height of the hands above the feet, in metres. */
const HANDS = 1.3;
/** Within these distances of a bullet the game plays its flyby, in metres: far and close
 * ones. The numbers are those of the projectile prefabs. */
const FLYBY = { pistol: 10, other: 15, close: 1.5 };
/** Nobody hears a bullet that starts this near: it is the listener's own. */
const OWN_SHOT = 3;
/** Longest flight that is looked at, in seconds. */
const FLIGHT = 3;
/** Seconds in which the sounds of a movement fade that is broken off. An estimate. */
const FADE = 0.1;

/** Milliseconds after a shot in which the next one belongs to the same burst. An estimate. */
const BURST_MS = 250;

/** A weapon whose shots are one loop, like the minigun. */
interface Burst { lastMs: number; readonly voices: Voice[] }

/** A reload or another movement with sounds at its moments. */
interface Movement {
  readonly weapon: EntityKey;
  readonly reload: boolean;
  /** Time of its last sound. */
  readonly endMs: number;
  readonly voices: Voice[];
}

/** What held weapons and tools sound like when their players use them. */
export class WeaponSounds {
  /** Held entities by the item in the hands of a player. */
  private readonly held = new Map<string, EntityKey>();
  private readonly items = new Map<EntityKey, string>();
  /** Parts that change the sound of the weapon that carries them. */
  private readonly parts = new Map<EntityKey, { weapon: EntityKey; kind: 'silencer' | 'brake' }>();
  /** What each player does now with the thing in the hands. */
  private readonly movements = new Map<EntityKey, Movement>();
  private readonly bursts = new Map<EntityKey, Burst>();
  private readonly world: SoundWorld;
  private readonly player: PrefabPlayer;
  private readonly agenda: Agenda;
  private readonly buildings: Buildings;

  constructor(world: SoundWorld, player: PrefabPlayer, agenda: Agenda, buildings: Buildings) {
    this.world = world;
    this.player = player;
    this.agenda = agenda;
    this.buildings = buildings;
  }

  clear(): void { this.held.clear(); this.items.clear(); this.parts.clear(); this.stop(); }

  /** Forget all movements and bursts. The pool ends their sounds. */
  stop(): void { this.movements.clear(); this.bursts.clear(); }

  /** End the movement of a player: another one starts, or the weapon is put away.
   * `next` is the signal of the other one. */
  private breakOff(owner: EntityKey, tMs: number, next: number | null = null): void {
    const movement = this.movements.get(owner);
    if (!movement) return;
    this.movements.delete(owner);
    // What came to its end rings out, and so does a shot when the next one follows. Some
    // weapons load each round with a reload of its own.
    if (tMs >= movement.endMs || (next !== null && (!movement.reload || next === RELOAD))) return;
    for (const voice of movement.voices) if (!voice.ended) this.player.pool.stop(voice, FADE, this.player.time(tMs));
  }

  /** Take over a new or changed row of a player. */
  watch(row: EntityState, tMs: number): void {
    const movement = this.movements.get(row.entity);
    if (!movement || this.weaponOf(row) === movement.weapon) return;
    this.agenda.add(tMs, () => { if (this.movements.get(row.entity) === movement) this.breakOff(row.entity, tMs); });
  }

  remove(entity: EntityKey): void {
    const item = this.items.get(entity);
    if (item !== undefined) {
      this.items.delete(entity);
      if (this.held.get(item) === entity) this.held.delete(item);
    }
    this.parts.delete(entity);
    this.movements.delete(entity);
    for (const voice of this.bursts.get(entity)?.voices ?? []) this.player.pool.stop(voice, FADE);
    this.bursts.delete(entity);
  }

  /** Take over a new or changed row of a held item. */
  see(row: EntityState): void {
    const item = row.components.heldEntity?.itemUid;
    if (!item) return;
    this.items.set(row.entity, item);
    this.held.set(item, row.entity);
  }

  /** Take over a part of a weapon. */
  seePart(row: EntityState, sounds: PrefabSounds): void {
    const weapon = row.components.parent?.entity;
    if (weapon && (sounds.silencer || sounds.brake)) this.parts.set(row.entity, { weapon, kind: sounds.silencer ? 'silencer' : 'brake' });
  }

  /** The entity in the hands of a player. */
  weaponOf(row: EntityState): EntityKey | null {
    const item = row.components.heldItem?.itemUid;
    return item ? this.held.get(item) ?? null : null;
  }

  prefabOf(entity: EntityKey | null): string | null {
    const id = entity === null ? null : this.world.row(entity)?.components.network.prefabId ?? null;
    return id === null ? null : `#${id}`;
  }

  signal(signal: SignalEvent): void {
    const row = this.world.row(signal.entity);
    if (!row) return;
    if (signal.signal === IMPACT) { this.impact(signal); return; }
    const isPlayer = row.components.player !== undefined;
    const owner = isPlayer ? signal.entity : signal.player ?? row.components.parent?.entity ?? null;
    const weapon = isPlayer ? this.weaponOf(row) : signal.entity;
    const prefab = this.prefabOf(weapon);
    if (!weapon || !prefab) return;
    // The movements of the thing in the hands replace each other.
    if (owner !== null && MOVEMENTS.has(signal.signal)) this.breakOff(owner, signal.tMs, signal.signal);
    const place = this.handsOf(owner) ?? this.placeOf(weapon);
    if (!place) return;
    const use: EffectUse = {
      tMs: signal.tMs, place, seed: signal.seq, own: owner !== null && owner === this.world.eyesOf,
      follow: owner === null ? null : out => this.follow(owner, out),
    };
    this.player.files.withPrefab(prefab, sounds => this.use(signal.signal, sounds, weapon, owner, use), true);
  }

  private use(signal: number, sounds: PrefabSounds, weapon: EntityKey, owner: EntityKey | null, use: EffectUse): void {
    if (signal === ATTACK || signal === ALTERNATE) {
      if (sounds.fields.loopDef) this.burst(sounds, weapon, use);
      const attack = this.attackOf(sounds, weapon);
      // A shot stays where it was fired, and a swing moves along.
      if (attack) this.player.effect(attack, { ...use, follow: null });
      else this.player.field(sounds, 'thirdPersonMeleeSound', use);
      const aims = owner !== null && ((this.world.row(owner)?.components.modelState?.flags ?? 0) & AIMING) !== 0;
      this.moments(sounds, signal === ALTERNATE ? 'alternate' : aims && sounds.actions.aimed ? 'aimed' : 'attack', weapon, owner, use);
    } else if (signal === RELOAD) this.moments(sounds, 'reload', weapon, owner, use);
    else if (signal === DEPLOY) {
      if (!this.moments(sounds, 'deploy', weapon, owner, use)) this.player.field(sounds, 'thirdPersonDeploySound', use);
    } else if (signal === THROW) {
      const thrown = sounds.effects.ThrowEffect3P?.[0];
      if (thrown) this.player.effect(thrown, use);
      else if (!this.player.field(sounds, 'throwSound3P', use)) this.player.field(sounds, 'thirdPersonMeleeSound', use);
    }
  }

  /** A shot starts the loop of the weapon or keeps it going. */
  private burst(sounds: PrefabSounds, weapon: EntityKey, use: EffectUse): void {
    const all = (field: string, tMs: number): (Voice | null)[] => (sounds.fields[field] ?? []).map((id, part) => {
      const definition = sounds.definitions[id];
      return definition ? this.player.pool.play(definition, { at: this.player.time(tMs), place: this.placeOf(weapon) ?? use.place, follow: use.follow, seed: use.seed + part, event: use.seed + part, own: use.own }) : null;
    });
    let burst = this.bursts.get(weapon);
    if (burst) burst.lastMs = use.tMs;
    else {
      all('startDef', use.tMs);
      burst = { lastMs: use.tMs, voices: all('loopDef', use.tMs).filter(voice => voice !== null) };
      this.bursts.set(weapon, burst);
    }
    const now = burst;
    this.agenda.add(use.tMs + BURST_MS, tMs => {
      if (now.lastMs !== use.tMs || this.bursts.get(weapon) !== now) return;
      this.bursts.delete(weapon);
      for (const voice of now.voices) this.player.pool.stop(voice, FADE, this.player.time(tMs));
      all('stopDef', tMs);
    });
  }

  private attackOf({ effects }: PrefabSounds, weapon: EntityKey): string | null {
    let kind: string | null = null;
    for (const part of this.parts.values()) if (part.weapon === weapon) kind = part.kind === 'silencer' || kind === null ? part.kind : kind;
    const special = kind === 'silencer' ? effects.silencedAttack : kind === 'brake' ? effects.muzzleBrakeAttack : undefined;
    return special?.[0] ?? effects.attackFX?.[0] ?? null;
  }

  /** The sounds in the course of a movement. Returns true when it has a deploy sound. */
  private moments(sounds: PrefabSounds, action: string, weapon: EntityKey, owner: EntityKey | null, use: EffectUse): boolean {
    let deploys = false;
    const moments = sounds.actions[action]?.moments ?? [];
    if (moments.length === 0) return false;
    const movement: Movement = { weapon, reload: action === 'reload', endMs: use.tMs + Math.max(...moments.map(({ time }) => time)) * 1000, voices: [] };
    if (owner !== null) this.movements.set(owner, movement);
    for (const moment of moments) {
      const field = moment.name === 'ThirdPersonReloadSound' ? 'reloadSounds' : moment.name === 'ThirdPersonDeploySound' ? 'thirdPersonDeploySound' : null;
      if (!field) continue;
      deploys ||= field === 'thirdPersonDeploySound';
      this.agenda.add(use.tMs + moment.time * 1000, tMs => {
        // Another movement or weapon ends this one.
        const row = owner === null ? undefined : this.world.row(owner);
        if ((owner !== null && this.movements.get(owner) !== movement) || (row?.components.player && this.weaponOf(row) !== weapon)) return;
        const place = this.handsOf(owner) ?? this.placeOf(weapon);
        if (!place) return;
        const definition = sounds.definitions[sounds.fields[field]?.[field === 'reloadSounds' ? moment.number : 0] ?? ''];
        const voice = this.player.sound(definition, { ...use, place, tMs, seed: use.seed + Math.round(moment.time * 1000) });
        if (voice) movement.voices.push(voice);
      });
    }
    return deploys;
  }

  /** A thing hits the ground. The server sends how hard, as a text from 0 upwards. */
  private impact(signal: SignalEvent): void {
    const place = this.placeOf(signal.entity), prefab = this.prefabOf(signal.entity);
    const hardness = Number(signal.text);
    if (!place || !prefab || !(hardness > 0)) return;
    this.player.files.withPrefab(prefab, sounds => {
      this.player.field(sounds, 'physImpactSoundDef', { tMs: signal.tMs, place, seed: signal.seq, gain: Math.min(1, hardness) });
    });
  }

  /** A bullet starts. It is heard when it passes the listener. */
  bullet(effect: EffectEvent): void {
    const { position, normal, scale, prefabId } = effect;
    if (!position || !normal) return;
    // The direction may be the velocity already.
    const length = Math.hypot(...normal), speed = length > 1.5 ? length : scale;
    if (!speed || length === 0) return;
    const { pool } = this.player;
    const { place: ear } = pool.listener;
    const from: Vec3 = [-position[0], position[1], position[2]], way: Vec3 = [-normal[0] / length, normal[1] / length, normal[2] / length];
    const x = ear[0] - from[0], y = ear[1] - from[1], z = ear[2] - from[2];
    const along = x * way[0] + y * way[1] + z * way[2];
    if (along <= 0 || along > speed * FLIGHT || Math.hypot(x, y, z) < OWN_SHOT) return;
    const place: Vec3 = [from[0] + way[0] * along, from[1] + way[1] * along, from[2] + way[2] * along];
    const distance = pool.distance(place);
    if (distance > FLYBY.other || wallBetween(this.buildings, from, place)) return;
    const pistol = /pistol/.test(effect.prefab ?? this.world.prefabName(prefabId) ?? '');
    if (pistol && distance > FLYBY.pistol) return;
    const prefab = `#${prefabId}`;
    this.player.files.withPrefab(prefab, sounds => {
      const use: EffectUse = { tMs: effect.tMs + along / speed * 1000, place, seed: effect.seq };
      if (distance > FLYBY.close || !this.player.field(sounds, 'closeFlybySound', use)) this.player.field(sounds, 'flybySound', use);
    });
  }

  private handsOf(player: EntityKey | null): Vec3 | null {
    const place = player === null ? null : this.world.place(player);
    return place ? [place[0], place[1] + HANDS, place[2]] : null;
  }

  private placeOf(entity: EntityKey): Vec3 | null {
    const place = this.world.place(entity);
    return place ? [...place] : null;
  }

  private follow(player: EntityKey, out: Vec3): boolean {
    const place = this.world.place(player);
    if (!place) return false;
    out[0] = place[0]; out[1] = place[1] + HANDS; out[2] = place[2];
    return true;
  }
}
