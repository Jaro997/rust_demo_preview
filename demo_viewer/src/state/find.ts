// The search of the F1 sheet: players, times, places, settings, and actions.

import type { Vec3 } from '../replay/types.ts';
import { clockLabel, parsePosition, parseTime } from '../utils.ts';
import { keyText, type Command } from './commands/index.ts';
import { matchPlayer, parseSearch } from './search.ts';
import type { SettingRow } from './settingsCatalog/index.ts';

export interface FindPlayer { readonly steamId: string; readonly name: string; readonly npc: boolean }

export type FindResult =
  | { readonly kind: 'player'; readonly player: FindPlayer }
  | { readonly kind: 'time'; readonly tMs: number; readonly label: string }
  /** `position` counts as the game does. */
  | { readonly kind: 'place'; readonly position: Vec3; readonly label: string }
  | { readonly kind: 'setting'; readonly row: SettingRow }
  | { readonly kind: 'action'; readonly command: Command };

export interface FindGroup { readonly title: string; readonly results: readonly FindResult[] }

/** What there is to find. */
export interface FindSource {
  readonly players: readonly FindPlayer[];
  readonly durationMs: number;
  /** Times count in seconds. */
  readonly seconds: boolean;
  readonly commands: readonly Command[];
  readonly settings: (query: string) => readonly SettingRow[];
}

/** Most results on the sheet. */
const MOST = 8;

/** How well a result fits: a smaller number is better. A group stands where its best
 * result puts it. */
const EXACT = 0, NAMED = 1, KNOWN_AS = 2, SETTING_KNOWN_AS = 3, PART = 4, WEAK = 5;

interface Hit { readonly rank: number; readonly result: FindResult }

/** Rank of a text with a label and more words, or null when it does not fit. */
function wordRank(query: string, label: string, words: string, knownAs: number): number | null {
  const name = label.toLowerCase(), more = words.toLowerCase().split(/\s+/);
  if (name.startsWith(query)) return NAMED;
  if (more.includes(query)) return knownAs;
  const all = [...name.split(/[\s,]+/), ...more];
  if (all.some(word => word.startsWith(query))) return PART;
  if (name.includes(query)) return WEAK;
  // Several words may stand in any order.
  return query.split(/\s+/).every(part => all.some(word => word.startsWith(part))) ? WEAK : null;
}

function playerHits(query: string, players: readonly FindPlayer[]): Hit[] {
  const search = parseSearch(query);
  const hits: Hit[] = [];
  for (const player of players) {
    const match = matchPlayer(search, player.name, player.steamId);
    if (match === null) continue;
    const rank = match === 'id' ? EXACT : player.name.toLowerCase().startsWith(search.text) ? NAMED : PART;
    hits.push({ rank: player.npc ? WEAK : rank, result: { kind: 'player', player } });
  }
  return hits.sort((a, b) => a.rank - b.rank || nameOf(a).localeCompare(nameOf(b)));
}

const nameOf = ({ result }: Hit): string => result.kind === 'player' ? result.player.name : '';

function placeHits(query: string, { durationMs, seconds }: FindSource): Hit[] {
  const tMs = parseTime(query);
  if (tMs !== null) {
    if (tMs > durationMs) return [];
    // A plain number can also be the start of a name.
    return [{ rank: /^\d+$/.test(query) ? KNOWN_AS : EXACT, result: { kind: 'time', tMs, label: `Go to ${clockLabel(tMs, seconds)}` } }];
  }
  const position = parsePosition(query);
  return position ? [{ rank: EXACT, result: { kind: 'place', position, label: 'Go to this position' } }] : [];
}

function settingHits(query: string, search: FindSource['settings']): Hit[] {
  return search(query).map(row => ({ rank: wordRank(query, row.label, row.words ?? '', SETTING_KNOWN_AS) ?? WEAK, result: { kind: 'setting', row } }));
}

function actionHits(query: string, commands: readonly Command[]): Hit[] {
  const hits: Hit[] = [];
  for (const command of commands) {
    const isKey = keyText(command.id).toLowerCase().split(' ').includes(query);
    const rank = isKey ? EXACT : wordRank(query, command.label, command.words ?? '', KNOWN_AS);
    if (rank !== null) hits.push({ rank, result: { kind: 'action', command } });
  }
  return hits.sort((a, b) => a.rank - b.rank);
}

/** Results in groups, the best group first. Every group gets a fair share of the places. */
export function find(query: string, source: FindSource): FindGroup[] {
  const text = query.trim().toLowerCase();
  if (text === '') return [];
  const groups = [
    { title: 'Players', hits: playerHits(text, source.players) },
    { title: 'Time and place', hits: placeHits(text, source) },
    { title: 'Settings', hits: settingHits(text, source.settings) },
    { title: 'Actions', hits: actionHits(text, source.commands) },
  ].filter(group => group.hits.length > 0);
  const best = (hits: readonly Hit[]): number => Math.min(...hits.map(hit => hit.rank));
  groups.sort((a, b) => best(a.hits) - best(b.hits));
  const taken = groups.map(() => 0);
  let free = MOST;
  for (let more = true; more && free > 0;) {
    more = false;
    groups.forEach((group, index) => {
      if (free === 0 || taken[index]! >= group.hits.length) return;
      taken[index]!++;
      free--;
      more = true;
    });
  }
  return groups.map((group, index) => ({ title: group.title, results: group.hits.slice(0, taken[index]).map(hit => hit.result) }));
}
