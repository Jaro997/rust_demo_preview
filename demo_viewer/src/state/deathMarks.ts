// Deaths on the timeline: marks for the watched player, and text for everybody.

import type { ActivityEvent } from '../replay/types.ts';
import { isSteamId } from './players.ts';

/** A jump to a death starts this long before it (ms). */
const LEAD_MS = 5000;

/** Converted files of older versions hold fewer deaths. */
export const FIRST_DEATHS_ONLY = 'This converted file lists only the first death of each player. Convert it again.';

/** Where a jump to a death lands. */
export function beforeDeath(tMs: number): number { return Math.max(0, tMs - LEAD_MS); }

/** Player deaths, without NPCs, disconnects, and players who went out of range. */
export function playerDeaths(activity: readonly ActivityEvent[]): ActivityEvent[] {
  return activity.filter(row => row.kind === 'died' && row.steamId !== null && isSteamId(row.steamId));
}

/** Width of a mark in pixels. */
const MARK_WIDTH = 2;

/** Pixel columns of the marks. Every mark stays on the track. */
export function markColumns(deaths: readonly ActivityEvent[], durationMs: number, width: number): number[] {
  if (durationMs <= 0 || width < MARK_WIDTH) return [];
  const last = width - MARK_WIDTH;
  return [...new Set(deaths.map(row => Math.min(last, Math.max(0, Math.round(row.tMs / durationMs * width) - MARK_WIDTH / 2))))];
}

const near = (deaths: readonly ActivityEvent[], tMs: number, withinMs: number): ActivityEvent[] =>
  deaths.filter(row => Math.abs(row.tMs - tMs) <= withinMs);

/** The death next to a time, or null when none is near. */
export function deathAt(deaths: readonly ActivityEvent[], tMs: number, withinMs: number): ActivityEvent | null {
  return near(deaths, tMs, withinMs).reduce<ActivityEvent | null>((best, row) => !best || Math.abs(row.tMs - tMs) < Math.abs(best.tMs - tMs) ? row : best, null);
}

/** Names that fit into the text of the timeline. */
const MOST_NAMES = 4;

/** Who died near a time, as text, or '' when nobody did. */
export function deathsNear(deaths: readonly ActivityEvent[], tMs: number, withinMs: number): string {
  const names = [...new Set(near(deaths, tMs, withinMs).map(row => row.name ?? row.steamId ?? ''))];
  if (names.length === 0) return '';
  const parts = names.length > MOST_NAMES ? [...names.slice(0, MOST_NAMES), `${names.length - MOST_NAMES} more`] : names;
  const last = parts.pop()!;
  return `${parts.length === 0 ? last : `${parts.join(', ')}${parts.length > 1 ? ',' : ''} and ${last}`} died`;
}
