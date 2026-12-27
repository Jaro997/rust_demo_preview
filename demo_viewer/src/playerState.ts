// The state of a player in one word, for the page and for the picture.

import type { EntityState } from './replay/types.ts';
import { PLAYER } from './scene/players/motion.ts';

/** A genuine SteamID64 is a 17-digit decimal beginning with 7656119. Rust
 * server-side NPC ids (scientists, etc.) are small integers and are not Steam
 * IDs, so the format alone separates the roster without replay re-generation. */
const STEAM_ID64 = /^7656119\d{10}$/;
export function isSteamId(id: string): boolean { return STEAM_ID64.test(id); }

/** One word for the state of a player. Everything that shows a state takes it from here. */
export type StateWord = 'dead' | 'downed' | 'asleep' | 'offline' | 'low hp' | 'out of range';

/** Bit of the player flags that the game calls Connected. */
const CONNECTED = 256;
/** Combat state of a dead player. */
const DEAD = 1;
const LOW_HEALTH = 50;

/** State of a player, or null for a healthy one. Only the health of the recorder is in a
 * demo, so nobody else can have a low one. */
export function stateWord(entity: EntityState | null | undefined, isRecorder: boolean): StateWord | null {
  if (!entity) return 'out of range';
  const { player, combat, flags, metabolism } = entity.components;
  if (combat?.state === DEAD) return 'dead';
  const bits = flags?.player ?? null;
  if (bits !== null) {
    if (bits & (PLAYER.wounded | PLAYER.incapacitated)) return 'downed';
    if (bits & PLAYER.sleeping) return 'asleep';
    // An NPC is never connected.
    if (!(bits & CONNECTED) && isSteamId(player?.steamId ?? '')) return 'offline';
  }
  const health = isRecorder ? combat?.health ?? metabolism?.health ?? null : null;
  return health !== null && health < LOW_HEALTH ? 'low hp' : null;
}
