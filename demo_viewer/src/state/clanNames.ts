// Names of clans. A demo holds only a number for each clan, so a clan is called after its
// first member in the demo, or as the user wants. Own names stay on this PC.

import { realClanId } from '../clans.ts';
import { readKept, writeKept } from './keptStorage.ts';
import { panels } from './panels.ts';
import { isSteamId, nameAt, observationsOf, UNKNOWN_NAME, type PlayerGroup } from './players.ts';
import { getSnapshot, update, type UiState } from './store.ts';

const STORAGE_KEY = 'rust-demo-preview.clan-names';
export const MAX_CLAN_NAME = 40;

/** Read stored names, an object `{ savedAt, names }`. Everything damaged is left out. */
export function parseClanNames(text: string | null): Map<string, string> {
  try {
    const stored = (JSON.parse(text ?? 'null') as { names?: unknown } | null)?.names;
    if (typeof stored !== 'object' || stored === null) return new Map();
    return new Map(Object.entries(stored).filter((entry): entry is [string, string] => realClanId(entry[0]) !== null && typeof entry[1] === 'string' && entry[1].trim() !== ''));
  } catch { return new Map(); }
}

export function loadClanNames(): Map<string, string> { return parseClanNames(readKept(STORAGE_KEY)); }

function saveClanNames(names: ReadonlyMap<string, string>): void {
  writeKept(STORAGE_KEY, JSON.stringify({ savedAt: Date.now(), names: Object.fromEntries(names) }));
}

/** Keep an own name for a clan. An empty one brings the usual name back. */
export function nameClan(clanId: string, name: string): void {
  const names = new Map(getSnapshot().clanNames), text = name.trim().slice(0, MAX_CLAN_NAME);
  if (text === '') names.delete(clanId); else names.set(clanId, text);
  update(s => { s.clanNames = names; });
  saveClanNames(names);
}

/** Turn the title of a clan in the player list into a field for its name, or back with null. */
export function askClanName(clanId: string | null): void { panels.set({ namingClan: clanId }); }

/** Name of a clan: the own one, or that of its first member. */
export function clanName(s: Pick<UiState, 'clanNames' | 'clanFirst'>, clanId: string): string {
  const first = s.clanFirst.get(clanId);
  return s.clanNames.get(clanId) ?? (first === undefined ? `Clan ${clanId}` : `Clan of ${first}`);
}

/** The same name where the page says already that it is a clan. */
export function clanLabel(s: Pick<UiState, 'clanNames' | 'clanFirst'>, clanId: string): string {
  return s.clanNames.get(clanId) ?? s.clanFirst.get(clanId) ?? clanId;
}

/** Title of a group of the player list. */
export function groupTitle(s: Pick<UiState, 'clanNames' | 'clanFirst'>, { kind, clanId, rows }: PlayerGroup, recorder: string): string {
  switch (kind) {
    case 'own':
      if (clanId !== null) return s.clanNames.get(clanId) ?? `${recorder} and clan`;
      return rows.every(row => row.isRecorder) ? recorder : `${recorder} and team`;
    case 'clan': return clanName(s, clanId ?? '');
    case 'others': return 'Other players';
    case 'alone': return 'Alone or small clans';
    case 'npcs': return 'NPCs';
    case 'away': return 'Out of range';
  }
}

/** Add the clans that show up for the first time, each with the name of the member whom
 * the demo showed first. The clan of the recorder is called after the recorder. Gives the
 * same map when no clan is new. */
export function firstMembers(known: ReadonlyMap<string, string>, s: Pick<UiState, 'active' | 'players' | 'activity' | 'recorderId'>): ReadonlyMap<string, string> {
  const found = new Map<string, { name: string; since: number }>();
  const meet = (steamId: string, clanId: string, name: string): void => {
    const since = steamId === s.recorderId ? -1 : observationsOf(s.players, steamId).find(row => row.entity !== null)?.seq ?? Infinity;
    const best = found.get(clanId);
    if (name !== UNKNOWN_NAME && (!best || since < best.since)) found.set(clanId, { name, since });
  };
  for (const [steamId, { components: { affiliation, player } }] of s.active) {
    const clanId = realClanId(affiliation?.clanId);
    if (clanId !== null && !known.has(clanId) && isSteamId(steamId)) meet(steamId, clanId, player?.name ?? UNKNOWN_NAME);
  }
  if (found.size === 0) return known;
  // The first member may have left before somebody else of the clan came into view.
  for (const { steamId, clanId } of s.activity) {
    if (steamId !== null && clanId !== null && found.has(clanId)) meet(steamId, clanId, nameAt(observationsOf(s.players, steamId), 0));
  }
  return new Map([...known, ...[...found].map(([clanId, { name }]) => [clanId, name] as const)]);
}
