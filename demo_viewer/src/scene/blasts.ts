// Where the explosives of a raid went off a moment ago.

import { EFFECT_LOOKBACK_MS } from '../replay/effects.ts';
import type { EffectEvent, Vec3 } from '../replay/types.ts';

const BLAST = /^(?:rocket_explosion|c4_explosion|satchel-charge-explosion|pfx_mlrs_rocket_explosion|beancan_grenade_explosion|40mm_he_explosion|cannonball_explosion|boulder_explosion)/;

/** True for the effect of an explosive that players raid with, by the path of its prefab.
 * The launcher counts the same ones for the timeline, in `overview.rs`. */
export function isBlast(prefab: string): boolean {
  const cut = prefab.lastIndexOf('/'), folder = prefab.slice(0, cut);
  // Helicopters, Bradleys, and SAM sites explode too, but nobody raids with them.
  if (folder.includes('/npc/') || (folder.includes('/vehicles/') && !folder.includes('mlrs'))) return false;
  return BLAST.test(prefab.slice(cut + 1));
}

/** Explosions this near to one belong together, in metres. A demo has those of the whole
 * map, and in a big fight there are several raids at once. */
const GROUP_RADIUS = 25;

const median = (values: number[]): number => values.sort((a, b) => a - b)[values.length >> 1]!;

export class Blasts {
  private places: { readonly tMs: number; readonly position: Vec3 }[] = [];

  /** Take the effects up to `tMs`. `anew`: the replay stands at another time. */
  add(effects: readonly EffectEvent[], tMs: number, anew = false): void {
    if (anew) this.places = [];
    for (const effect of effects) {
      if (effect.position && effect.prefab !== null && isBlast(effect.prefab)) this.places.push({ tMs: effect.tMs, position: effect.position });
    }
    this.places = this.places.filter(place => tMs - place.tMs < EFFECT_LOOKBACK_MS);
  }

  /** Middle of the largest group of explosions, in the axes of the game. Of equal groups the
   * newest one counts. Null when there were none. */
  get middle(): Vec3 | null {
    const all = this.places.map(place => place.position);
    let group: Vec3[] = [];
    for (const [x, , z] of all) {
      const near = all.filter(other => Math.hypot(other[0] - x, other[2] - z) < GROUP_RADIUS);
      if (near.length >= group.length) group = near;
    }
    if (group.length === 0) return null;
    const along = (axis: 0 | 1 | 2): number => median(group.map(position => position[axis]));
    return [along(0), along(1), along(2)];
  }
}
