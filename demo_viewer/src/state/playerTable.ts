// The table of all players. It tells more about everybody than the player list and is
// sorted by one of its columns. No DOM, no React.

import { clanLabel } from './clanNames.ts';
import { clanOf, compareNames, deathTimes, itemInHands, playerGroups, type PlayerRow, type StateWord } from './players.ts';
import type { UiState } from './store.ts';

export type TableColumn = 'name' | 'clan' | 'holding' | 'state' | 'deaths' | 'distance';

export interface TableSort {
  readonly column: TableColumn;
  /** The largest value stands at the top. */
  readonly down: boolean;
}

/** A click on the head of a column sorts by it, and one more turns the order. Who died
 * most is the first question about deaths. */
export function nextSort({ column, down }: TableSort, clicked: TableColumn): TableSort {
  return { column: clicked, down: clicked === column ? !down : clicked === 'deaths' };
}

/** One row. Null is an empty cell: the demo does not tell it. */
export interface TableRow extends PlayerRow {
  /** He is not here. */
  away: boolean;
  clan: string | null;
  /** Name of the item in his hands. */
  holding: string | null;
  deaths: number | null;
  /** Whole metres from the camera. */
  metres: number | null;
}

/** Everybody whom the search leaves. `metresTo` measures from the camera to an entity. */
export function tableRows(s: UiState, query: string, metresTo: (entity: string) => number | null): TableRow[] {
  // At the very start everybody is still on his way, as in the list.
  const groups = playerGroups(s, query).filter(group => group.kind !== 'away' || !s.starting || query.trim() !== '');
  return groups.flatMap(group => group.rows).map(row => {
    const { steamId } = row, entity = s.active.get(steamId), item = entity ? itemInHands(entity.components) : null;
    const clanId = clanOf(s, steamId), metres = entity ? metresTo(entity.entity) : null;
    return {
      ...row,
      away: !entity,
      clan: clanId === null ? null : clanLabel(s, clanId),
      holding: item?.displayName ?? item?.shortname ?? null,
      deaths: deathTimes(s.activity, steamId).length || null,
      metres: metres === null ? null : Math.round(metres),
    };
  });
}

/** The words of the player list, the worst first. Null is somebody who is well. */
const STATES: readonly (StateWord | null)[] = ['dead', 'downed', 'low hp', null, 'asleep', 'offline', 'out of range'];

function sortValue(row: TableRow, column: TableColumn): string | number | null {
  switch (column) {
    case 'state': return STATES.indexOf(row.state);
    case 'distance': return row.metres;
    default: return row[column];
  }
}

/** The rows in the order of a column. Empty cells stay at the end when the order turns,
 * and equal ones are sorted by name. */
export function sortRows(rows: readonly TableRow[], { column, down }: TableSort): TableRow[] {
  const order = (a: string | number, b: string | number): number =>
    (typeof a === 'string' ? compareNames(a, String(b)) : a - Number(b)) * (down ? -1 : 1);
  return rows.map(row => ({ row, value: sortValue(row, column) })).sort((a, b) =>
    (a.value === null || b.value === null ? Number(a.value === null) - Number(b.value === null) : order(a.value, b.value))
    || compareNames(a.row.name, b.row.name) || (a.row.steamId < b.row.steamId ? -1 : 1)).map(({ row }) => row);
}

/** Who has gone while his row stands still. */
const goneRow = (row: TableRow): TableRow => ({ ...row, away: true, state: 'out of range', held: null, holding: null, metres: null });

/** The table while it is open. */
export class LiveTable {
  private shown: readonly TableRow[] = [];
  private placesFor = '';

  /** `hold`: the pointer is over the rows, so none of them moves. Only what they show is
   * new. Another order or another search still counts at once. */
  read(rows: readonly TableRow[], sort: TableSort, query: string, hold: boolean): readonly TableRow[] {
    const placesFor = JSON.stringify([sort, query]);
    if (hold && placesFor === this.placesFor) {
      const now = new Map(rows.map(row => [row.steamId, row]));
      this.shown = this.shown.map(row => now.get(row.steamId) ?? goneRow(row));
    } else this.shown = sortRows(rows, sort);
    this.placesFor = placesFor;
    return this.shown;
  }
}
