// The lists of deaths and of chat lines.

import type { ActivityEvent, ChatEvent, EntityState } from '../replay/types.ts';
import { realClanId } from '../utils.ts';
import type { EventsTab } from './panels.ts';
import { isSteamId, UNKNOWN_NAME } from './players.ts';
import { matchPlayer, parseSearch } from './search.ts';

const ACTIVITY_TEXT: Record<ActivityEvent['kind'], string> = {
  died: 'died',
  disconnected: 'disconnected',
  left: 'went out of range',
};

/** Formatting that Rust puts into chat text, such as <color=#fa5>. */
const RICH_TEXT = /<\/?(?:color|size|b|i|u|s|material|quad|mark|sprite|noparse)(?:=[^<>]*)?>/gi;

/** Chat line without formatting. Many servers put the name into the text and
 * leave the sender name empty, so the name comes from there. */
export function chatLine(sender: ChatEvent['sender'], text: string): { who: string; text: string } {
  const plain = text.replace(RICH_TEXT, '');
  if (sender.name) return { who: sender.name, text: plain };
  const named = /^([^:]{1,64}): +(\S.*)$/s.exec(plain);
  return named ? { who: named[1]!, text: named[2]! } : { who: sender.steamId ?? 'Server', text: plain };
}

export interface EventRow {
  key: string;
  tMs: number;
  steamId: string | null;
  who: string;
  text: string;
  kind: 'chat' | ActivityEvent['kind'];
  /** Clan at that moment. Chat does not record it. */
  clanId?: string | null;
}

/** What the list shows. */
export interface EventView {
  tab: Exclude<EventsTab, 'marks'>;
  query: string;
  /** Only these players, or everybody with null. */
  only: ReadonlySet<string> | null;
  /** Also who left without dying. */
  leaves: boolean;
}

/** Rows of a tab in the order of time. The deaths are those of the whole demo. */
export function eventRows(chat: readonly ChatEvent[], activity: readonly ActivityEvent[], { tab, query, only, leaves }: EventView): EventRow[] {
  const rows = tab === 'chat'
    ? chat.map(({ seq, tMs, sender, text }): EventRow => ({ key: `c${seq}`, tMs, steamId: sender.steamId, ...chatLine(sender, text), kind: 'chat' }))
    : activity.filter(({ kind }) => leaves || kind === 'died').map(({ seq, tMs, steamId, name, kind, clanId }): EventRow =>
      ({ key: `a${seq}`, tMs, steamId, who: name ?? (steamId === null ? UNKNOWN_NAME : isSteamId(steamId) ? steamId : `NPC ${steamId}`), text: ACTIVITY_TEXT[kind], kind, clanId: realClanId(clanId) }));
  const search = parseSearch(query);
  return rows.filter(row => (!only || (row.steamId !== null && only.has(row.steamId)))
    && (matchPlayer(search, row.who, row.steamId) !== null || (tab === 'chat' && row.text.toLowerCase().includes(search.text))));
}

/** Everybody who was seen in a clan, and the recorder. Chat lines do not name a clan. */
export function clanMembers(activity: readonly ActivityEvent[], active: ReadonlyMap<string, EntityState>, recorderId: string | null, clanId: string | null): ReadonlySet<string> {
  const members = new Set<string>();
  if (recorderId !== null) members.add(recorderId);
  if (clanId === null) return members;
  for (const row of activity) if (row.steamId !== null && row.clanId === clanId) members.add(row.steamId);
  for (const [steamId, row] of active) if (row.components.affiliation?.clanId === clanId) members.add(steamId);
  return members;
}

/** Number of rows up to a time. The rows are in time order. */
export function countUntil(rows: readonly { tMs: number }[], tMs: number): number {
  let from = 0, to = rows.length;
  while (from < to) {
    const middle = (from + to) >> 1;
    if (rows[middle]!.tMs <= tMs) from = middle + 1;
    else to = middle;
  }
  return from;
}

/** Rows in the page at first, and how many more come when one scrolls to an end. */
export const ROWS_SHOWN = 200;

/** Part of a list that is in the page: `size` rows from the place `from` on, or fewer at
 * the end. */
export interface RowWindow { readonly from: number; readonly size: number }

/** The rows around the place `line`. */
export function rowsAround(line: number, total: number): RowWindow {
  return { from: Math.max(0, Math.min(line - ROWS_SHOWN / 2, total - ROWS_SHOWN)), size: ROWS_SHOWN };
}

/** More rows at the end, or at the start with a negative count. */
export function grow({ from, size }: RowWindow, rows: number): RowWindow {
  const start = Math.max(0, rows < 0 ? from + rows : from);
  return { from: start, size: from + size + Math.max(0, rows) - start };
}
