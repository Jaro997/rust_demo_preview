// Effects of the game: an explosion, the impact of a bullet, the sound of a
// lock. They are no state, so the engine sends the page those of the time that a
// step crossed, and after a seek those of the last seconds.

import { isKnownVec3 } from '../utils.ts';
import type { EffectEvent, EntityKey, EntityState, FxEvent, ReplayEvent, ReplayState, Vec3 } from './types.ts';

/** A seek gives the effects of this long before its time, because smoke that began
 * then can still be there. */
export const EFFECT_LOOKBACK_MS = 15_000;
/** Most effects in one reply. A second of a big raid has about a hundred. */
export const MAX_EFFECTS = 2_000;
/** Type of the event for an entity that breaks into pieces. */
export const BROKEN = 2;
/** The way of a removal in which the game shows pieces. */
const BREAKS = 1;
/** Deepest chain of parents that is followed. */
const MAX_PARENTS = 16;
const RADIANS = Math.PI / 180;
const ZERO: Vec3 = [0, 0, 0];
const UP: Vec3 = [0, 1, 0];
const AHEAD: Vec3 = [0, 0, 1];

/** Turn a direction by an angle of the game: first Z, then X, then Y. */
function turned([x, y, z]: Vec3, rotation: Vec3): Vec3 {
  const [cx, cy, cz] = rotation.map(angle => Math.cos(angle * RADIANS));
  const [sx, sy, sz] = rotation.map(angle => Math.sin(angle * RADIANS));
  [x, y] = [x * cz - y * sz, x * sz + y * cz];
  [y, z] = [y * cx - z * sx, y * sx + z * cx];
  return [x * cy + z * sy, y, z * cy - x * sy];
}

interface Place { position: Vec3; normal: Vec3 | null }

/** Bring a place on an entity into the world. Null when the entity or something it
 * stands on has no known place. */
export function placeInWorld(entities: ReplayState['entities'], entity: EntityKey, place: Place): Place | null {
  let { position, normal } = place, row: EntityState | undefined = entities.get(entity);
  for (let depth = 0; row && depth < MAX_PARENTS; depth++) {
    const { transform, parent } = row.components, own = transform?.position, rotation = transform?.rotation;
    const host = parent?.entity ? entities.get(parent.entity) : undefined;
    const known = isKnownVec3(own);
    // A lock has no place of its own.
    if (!known && !host) return null;
    if (known) {
      if (isKnownVec3(rotation)) {
        position = turned(position, rotation);
        normal &&= turned(normal, rotation);
      }
      position = [position[0] + own[0], position[1] + own[1], position[2] + own[2]];
      if (transform?.space !== 'parent-local' && !(transform?.space === 'unverified' && host)) return { position, normal };
    }
    row = host;
  }
  return null;
}

/** The entity of a network number at the time of `state`. */
function entityOf(state: ReplayState, id: string | null): EntityKey | null {
  const generation = id === null ? undefined : state.generations.get(id);
  const key = `${id}:${generation}`;
  return generation !== undefined && state.entities.has(key) ? key : null;
}

export function effectOf(event: FxEvent, state: ReplayState): EffectEvent {
  const origin = isKnownVec3(event.origin) ? event.origin : null, normal = isKnownVec3(event.normal) ? event.normal : null;
  const effect: EffectEvent = {
    tMs: event.tMs, seq: event.seq, prefabId: event.pooledStringId, prefab: event.pooledStringName, type: event.effectType ?? 0,
    position: origin, normal, scale: event.scale, number: event.number,
    entity: null, local: null, bone: event.bone, source: entityOf(state, event.sourceEntityId), sourceSteamId: event.sourceSteamId,
  };
  if (event.targetId === null) return effect;
  // The demo leaves out a place that is zero.
  const local = { position: origin ?? ZERO, normal };
  const entity = entityOf(state, event.targetId), place = entity === null ? null : placeInWorld(state.entities, entity, local);
  return { ...effect, entity, local, position: place?.position ?? null, normal: place?.normal ?? null };
}

/** Broken entities by the number of their event, the oldest first. The state no longer has
 * them, and a short jump forward still needs them. */
export type BrokenEntities = Map<number, EffectEvent>;
/** Most broken entities that are kept. */
const MAX_BROKEN = 1_000;

/** The effects of one move of the engine, each with its place at its own time. */
export class EffectCollector {
  private readonly rows: EffectEvent[] = [];
  private readonly broken: BrokenEntities;
  private readonly after: number;
  /** Effects at `after` or before are left out. */
  constructor(broken: BrokenEntities = new Map(), after = -Infinity) {
    this.broken = broken;
    this.after = after;
  }
  read(event: ReplayEvent, state: ReplayState): void {
    if (event.kind === 'fx.event' && event.tMs > this.after) this.rows.push(effectOf(event, state));
  }
  /** Take an event that the state has passed already. */
  readAgain(event: ReplayEvent, state: ReplayState): void {
    const broken = event.kind === 'entity.remove' && event.tMs > this.after ? this.broken.get(event.seq) : undefined;
    if (broken) this.rows.push(broken);
    else this.read(event, state);
  }
  /** Look at an event before the state follows it, because a removed entity is gone after. */
  readBefore(event: ReplayEvent, state: ReplayState): void {
    if (event.kind !== 'entity.remove' || event.rawMode !== BREAKS) return;
    const row = state.entities.get(event.entity), prefabId = row?.components.network.prefabId;
    const place = row && placeInWorld(state.entities, event.entity, { position: ZERO, normal: UP });
    if (typeof prefabId !== 'number' || !place) return;
    const ahead = placeInWorld(state.entities, event.entity, { position: ZERO, normal: AHEAD })?.normal ?? null;
    const broken: EffectEvent = {
      tMs: event.tMs, seq: event.seq, prefabId, prefab: null, type: BROKEN, position: place.position, normal: place.normal, ahead, scale: null,
      number: row.components.building?.grade ?? null, entity: event.entity, local: null, bone: null, source: null, sourceSteamId: null,
    };
    this.broken.delete(event.seq);
    this.broken.set(event.seq, broken);
    if (this.broken.size > MAX_BROKEN) this.broken.delete(this.broken.keys().next().value!);
    if (event.tMs > this.after) this.rows.push(broken);
  }

  take(): EffectEvent[] { return this.rows.slice(-MAX_EFFECTS); }
}
