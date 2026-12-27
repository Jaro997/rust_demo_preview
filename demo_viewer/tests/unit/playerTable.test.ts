import assert from 'node:assert/strict';
import { test } from 'node:test';
import { activePlayers } from '../../src/state/players.ts';
import { LiveTable, nextSort, sortRows, tableRows, type TableColumn, type TableRow } from '../../src/state/playerTable.ts';
import { initialUiState, type UiState } from '../../src/state/store.ts';
import type { ActivityEvent, Components, EntityState, Snapshot } from '../../src/replay/types.ts';

const id = (last: number): string => `7656119000000${String(last).padStart(4, '0')}`;
const [REC, ANN, BOB, CAT, GONE] = [1, 2, 3, 4, 5].map(id) as [string, string, string, string, string];
const HERE = 256;

function row(steamId: string, name: string, clanId: string | null, extras: Partial<Components> = {}): EntityState {
  return { entity: `${name}:0`, components: { network: { prefabId: null, group: null }, player: { steamId, name }, affiliation: { clanId, teamId: null }, flags: { entity: null, player: HERE }, ...extras } };
}
const rifle: Partial<Components> = {
  heldItem: { itemUid: '10' },
  inventory: { main: null, wear: null, belt: { uid: '9', slots: 6, items: [{ uid: '10', itemId: 7, slot: 0, amount: 1, skinId: null, shortname: 'rifle.ak', displayName: 'Assault Rifle' }] } },
};
const dead: Partial<Components> = { combat: { state: 1, health: 100, maxHealth: null, maxHealthOverride: null } };
const event = (kind: ActivityEvent['kind'], steamId: string, tMs: number, clanId: string | null = null): ActivityEvent => ({ tMs, seq: tMs, kind, steamId, name: null, clanId });

const PEOPLE = (): EntityState[] => [row(REC, 'Zoe', '25', rifle), row(ANN, 'ann', '571', dead), row(BOB, 'Bob', null), row(CAT, 'cat', '571')];
const METRES: Record<string, number> = { 'Zoe:0': 0.2, 'ann:0': 84.4, 'Bob:0': 7.6 };

function page(entities = PEOPLE(), change: Partial<UiState> = {}): UiState {
  const snapshot: Snapshot = { tMs: 100_000, afterSeq: 0, entities, chat: [], endpoints: [], activity: [], signals: [] };
  return {
    ...initialUiState(), snapshot, active: activePlayers(snapshot), recorderId: REC, recorderClan: '25',
    players: { players: [{ steamId: GONE, observations: [{ tMs: 0, seq: 90, entity: 'x:0', name: 'Gone' }] }] },
    activity: [event('died', ANN, 10), event('died', ANN, 200_000), event('died', GONE, 20, '571'), event('left', GONE, 30, '571')],
    clanNames: new Map([['25', 'Home']]), clanFirst: new Map([['571', 'outcast']]), ...change,
  };
}
const rows = (s = page(), query = ''): TableRow[] => tableRows(s, query, entity => METRES[entity] ?? null);
const names = (list: readonly TableRow[]): string[] => list.map(entry => entry.name);
const sorted = (column: TableColumn, down = false): string[] => names(sortRows(rows(), { column, down }));

test('a row tells the clan, the item, the deaths of the whole demo, and the distance', () => {
  const told = (steamId: string): unknown[] => {
    const { clan, holding, held, state, deaths, metres, away } = rows().find(entry => entry.steamId === steamId)!;
    return [clan, holding, held, state, deaths, metres, away];
  };
  assert.deepEqual(told(REC), ['Home', 'Assault Rifle', 'rifle.ak', null, null, 0, false]);
  assert.deepEqual(told(ANN), ['outcast', null, null, 'dead', 2, 84, false]);
  assert.deepEqual(told(CAT), ['outcast', null, null, null, null, null, false], 'nobody knows the place');
  assert.deepEqual(told(GONE), ['outcast', null, null, 'out of range', 1, null, true]);
});

test('the table has the players that the search of the list leaves', () => {
  assert.deepEqual(names(rows()).sort(), ['Bob', 'Gone', 'Zoe', 'ann', 'cat']);
  assert.deepEqual(names(rows(page(), 'AN')), ['ann']);
  assert.deepEqual(names(rows(page(), GONE)), ['Gone']);
  const starting = page([], { starting: true });
  assert.deepEqual([names(rows(starting)), names(rows(starting, 'gone'))], [[], ['Gone']], 'nobody is out of range before the first player is there');
});

test('each column sorts, equal rows by name, and empty cells stay at the end', () => {
  assert.deepEqual(sorted('name'), ['ann', 'Bob', 'cat', 'Gone', 'Zoe']);
  assert.deepEqual(sorted('name', true), ['Zoe', 'Gone', 'cat', 'Bob', 'ann']);
  assert.deepEqual(sorted('clan'), ['Zoe', 'ann', 'cat', 'Gone', 'Bob']);
  assert.deepEqual(sorted('clan', true), ['ann', 'cat', 'Gone', 'Zoe', 'Bob']);
  assert.deepEqual(sorted('holding'), ['Zoe', 'ann', 'Bob', 'cat', 'Gone']);
  assert.deepEqual(sorted('state'), ['ann', 'Bob', 'cat', 'Zoe', 'Gone']);
  assert.deepEqual(sorted('deaths', true), ['ann', 'Gone', 'Bob', 'cat', 'Zoe']);
  assert.deepEqual(sorted('deaths'), ['Gone', 'ann', 'Bob', 'cat', 'Zoe']);
  assert.deepEqual(sorted('distance'), ['Zoe', 'Bob', 'ann', 'cat', 'Gone']);
  assert.deepEqual(sorted('distance', true), ['ann', 'Bob', 'Zoe', 'cat', 'Gone']);
});

test('a click on a head sorts by it, and the next click turns the order', () => {
  const first = nextSort({ column: 'name', down: true }, 'distance');
  assert.deepEqual(first, { column: 'distance', down: false });
  assert.deepEqual(nextSort(first, 'distance'), { column: 'distance', down: true });
  assert.deepEqual(nextSort(first, 'deaths'), { column: 'deaths', down: true }, 'the most deaths first');
});

test('no row moves while the pointer is over the table, but the values are new', () => {
  const table = new LiveTable(), near = { column: 'distance', down: false } as const;
  assert.deepEqual(names(table.read(rows(), near, '', false)), ['Zoe', 'Bob', 'ann', 'cat', 'Gone']);
  const moved = tableRows(page([...PEOPLE().slice(0, 2), row(id(9), 'New', null)]), '', entity => entity === 'ann:0' ? 0 : 50);
  const held = table.read(moved, near, '', true);
  assert.deepEqual(names(held), ['Zoe', 'Bob', 'ann', 'cat', 'Gone']);
  assert.deepEqual(held.map(entry => entry.metres), [50, null, 0, null, null]);
  assert.deepEqual([held[1]!.state, held[1]!.away], ['out of range', true], 'Bob has gone');
  assert.deepEqual(names(table.read(moved, { column: 'name', down: false }, '', true)), ['ann', 'Gone', 'New', 'Zoe'], 'a click on a head counts at once');
  assert.deepEqual(names(table.read(moved, near, '', false)), ['ann', 'New', 'Zoe', 'Gone']);
});
