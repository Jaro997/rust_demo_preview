// What has become of a player, in words: `downed`, `dead 0:04`, `out of range 3:10`.

import { playerState, stateText, type DemoPlayers } from './players.ts';

/** The player has not been there yet. */
export const WAITING = 'waiting';

/** State of a player with the time since when, or null for one who is well. */
export function stateNote(s: DemoPlayers, steamId: string): string | null {
  const { word, seen } = playerState(s, steamId);
  if (!seen) return WAITING;
  return word === null || word === 'low hp' ? null : stateText(s, steamId);
}

/** Nobody stands or moves there, so the picture stands still. */
export function isGone(note: string | null): boolean { return note !== null && /^(?:dead|offline|out of range)/.test(note); }
