import assert from 'node:assert/strict';
import { test } from 'node:test';
import { activePlayers, LiveList, neighbour, playerGroups, playerState, stateText, stateWord, walkable, type DemoPlayers, type PlayerGroup } from '../../src/state/players.ts';
import { defaultSettings } from '../../src/state/settings.ts';
import type { ActivityEvent, Components, EntityState, Manifest, PlayerCatalog, Snapshot } from '../../src/replay/types.ts';

const id = (last: number): string => `7656119000000${String(last).padStart(4, '0')}`;
const [REC, BOB, ANN, ALICE, ZED, SOLO, LONER, GONE] = [1, 2, 3, 4, 5, 6, 7, 8].map(id) as [string, string, string, string, string, string, string, string];
const HERE = 256, HIDDEN_TEAM = '18446744073709551615';

function row(steamId: string, name: string, clanId: string | null, extras: Partial<Components> = {}, teamId: string | null = null): EntityState {
  return { entity: `${steamId}:0`, components: { network: { prefabId: null, group: null }, player: { steamId, name }, affiliation: { clanId, teamId }, flags: { entity: null, player: HERE }, ...extras } };
}
const dead: Partial<Components> = { combat: { state: 1, health: 100, maxHealth: null, maxHealthOverride: null } };
const flags = (player: number): Partial<Components> => ({ flags: { entity: null, player } });

function demo(entities: EntityState[], change: Partial<DemoPlayers> = {}, tMs = 100_000): DemoPlayers {
  const snapshot: Snapshot = { tMs, afterSeq: 0, entities, chat: [], endpoints: [], activity: [], signals: [] };
  const players: PlayerCatalog = { players: [
    ...entities.map((entity, seq) => ({ steamId: entity.components.player!.steamId!, observations: [{ tMs: 0, seq, entity: entity.entity, name: entity.components.player!.name }] })),
    { steamId: GONE, observations: [{ tMs: 0, seq: 90, entity: 'x:0', name: 'Gone' }] },
    { steamId: '99', observations: [{ tMs: 0, seq: 91, entity: 'y:0', name: 'Gone guard' }] },
  ] };
  return { players, kinds: new Map(), snapshot, active: activePlayers(snapshot), recorderId: REC, recorderClan: '25', activity: [], manifest: { allDeaths: true } as Manifest, settings: defaultSettings(), ...change };
}

const RAID = (): EntityState[] => [
  row(ALICE, 'Alice', '571'), row(BOB, 'bob', '25'), row(REC, 'Zoe', '25', {}, '1468'), row(ANN, 'Ann', null, {}, '1468'), row(ZED, 'Zed', '571', {}, HIDDEN_TEAM),
  row(SOLO, 'Solo', '9', {}, HIDDEN_TEAM), row(LONER, 'Loner', null), row('5680', 'Scientist', null, flags(32_768)),
];
const shape = (groups: readonly PlayerGroup[]): [string, string[]][] => groups.map(group => [group.key, group.rows.map(entry => entry.name)]);
const event = (kind: ActivityEvent['kind'], steamId: string, tMs: number, clanId: string | null = null): ActivityEvent => ({ tMs, seq: tMs, kind, steamId, name: null, clanId });

test('the group of the recorder comes first, then the clans, single players, NPCs, and who is away', () => {
  assert.deepEqual(shape(playerGroups(demo(RAID()))), [
    ['own', ['Zoe', 'Ann', 'bob']], ['571', ['Alice', 'Zed']], ['alone', ['Loner', 'Solo']], ['npcs', ['Scientist']], ['away', ['Gone', 'Gone guard']],
  ]);
});

test('a larger clan stands above a smaller one, and one list has no clans', () => {
  const more = [...RAID(), row(id(20), 'M', '700'), row(id(21), 'N', '700'), row(id(22), 'O', '700')];
  assert.deepEqual(playerGroups(demo(more)).map(group => group.key), ['own', '700', '571', 'alone', 'npcs', 'away']);
  const oneList = demo(more, { settings: { ...defaultSettings(), oneList: true } });
  assert.deepEqual(shape(playerGroups(oneList)).slice(0, 2), [['own', ['Zoe', 'Ann', 'bob']], ['others', ['Alice', 'Loner', 'M', 'N', 'O', 'Solo', 'Zed']]]);
});

test('the clan of the recorder stays together while the recorder is away', () => {
  const groups = playerGroups(demo(RAID().filter(entry => entry.components.player!.steamId !== REC)));
  assert.deepEqual(shape(groups)[0], ['own', ['bob']]);
});

test('who comes later has a name already, and an ID that only the statistics know has no row', () => {
  const s = demo([row(REC, 'Zoe', '25')], { players: { players: [
    { steamId: GONE, observations: [{ tMs: 900_000, seq: 9, entity: 'x:0', name: 'Later' }] },
    { steamId: LONER, observations: [{ tMs: 0, seq: 1, entity: null, name: null }] },
  ] } });
  assert.deepEqual(shape(playerGroups(s)), [['own', ['Zoe']], ['away', ['Later']]]);
});

test('a search finds names and Steam IDs, and keeps the groups', () => {
  const s = demo(RAID());
  assert.deepEqual(shape(playerGroups(s, 'ZED')), [['571', ['Zed']]]);
  assert.deepEqual(shape(playerGroups(s, GONE)), [['away', ['Gone']]]);
  assert.equal(playerGroups(s, GONE)[0]!.rows[0]!.foundById, true);
  assert.deepEqual(playerGroups(s, 'nobody'), []);
});

test('a row shows the item in the hands and one word', () => {
  const inventory: Components['inventory'] = { main: null, wear: null, belt: { uid: '9', slots: 6, items: [{ uid: '10', itemId: 7, slot: 0, amount: 1, skinId: null, shortname: 'rifle.ak', displayName: 'Assault Rifle' }] } };
  const [first] = playerGroups(demo([row(REC, 'Zoe', '25', { inventory, heldItem: { itemUid: '10' }, combat: { state: null, health: 39, maxHealth: null, maxHealthOverride: null } })]));
  assert.equal(first!.rows[0]!.held, 'rifle.ak');
  assert.equal(first!.rows[0]!.state, 'low hp');
});

test('the open list is the same object until something changes', () => {
  const list = new LiveList(), first = list.read(demo(RAID()), '', false);
  assert.equal(list.read(demo(RAID()), '', false), first, 'a new snapshot with the same players');
  const moved = list.read(demo([...RAID().filter(entry => entry.components.player!.steamId !== ZED), row(ZED, 'Zed', '571', dead)]), '', false);
  assert.notEqual(moved, first);
  assert.equal(moved[0], first[0], 'a group without a change stays');
  assert.equal(moved[1]!.rows[1]!.state, 'dead');
});

test('no row moves while the pointer is over the list', () => {
  const list = new LiveList(), before = shape(list.read(demo(RAID()), '', false));
  const later = demo([...RAID().filter(entry => entry.components.player!.steamId !== ALICE), row(id(30), 'Aaron', '25')], { players: demo(RAID()).players });
  const held = list.read(later, '', true);
  assert.deepEqual(shape(held), before);
  assert.equal(held[1]!.rows[0]!.state, 'out of range', 'Alice left, and her row says so');
  assert.deepEqual(shape(list.read(later, 'aaron', true)), [['own', ['Aaron']]], 'a search still works');
  assert.deepEqual(shape(list.read(later, '', false))[0], ['own', ['Zoe', 'Aaron', 'Ann', 'bob']]);
});

test('one word for the state, the worst first', () => {
  const word = (extras: Partial<Components>, steamId = BOB, isRecorder = false): string | null => stateWord(row(steamId, 'P', null, extras), isRecorder);
  assert.equal(word({}), null);
  assert.equal(word({ ...dead, ...flags(16) }), 'dead');
  assert.equal(word(flags(HERE | 64 | 16)), 'downed');
  assert.equal(word(flags(HERE | 524_288)), 'downed');
  assert.equal(word(flags(16)), 'asleep');
  assert.equal(word(flags(32_768)), 'offline');
  assert.equal(word(flags(32_768), '5680'), null, 'an NPC is never connected');
  const hurt: Partial<Components> = { combat: { state: null, health: 30, maxHealth: null, maxHealthOverride: null } };
  assert.equal(word(hurt), null, 'nobody knows the health of others');
  assert.equal(word(hurt, REC, true), 'low hp');
  assert.equal(stateWord(undefined, false), 'out of range');
  assert.deepEqual([{}, dead, flags(HERE | 64), flags(16), flags(0)].map(extras => walkable(row(BOB, 'P', null, extras))), [true, false, true, false, false]);
  assert.equal(walkable(undefined), false);
});

test('the log says since when a player is dead, offline, or away', () => {
  const state = (entities: EntityState[], activity: ActivityEvent[], tMs: number, change: Partial<DemoPlayers> = {}): string => stateText(demo(entities, { activity, ...change }, tMs), BOB);
  const died = [row(BOB, 'bob', '25', dead)];
  assert.equal(state(died, [event('died', BOB, 20_000), event('died', BOB, 96_000)], 100_000), 'dead 0:04');
  assert.equal(state(died, [event('died', BOB, 20_000)], 100_000, { manifest: {} as Manifest }), 'dead', 'the file lists only some deaths');
  const gone = (activity: ActivityEvent[], tMs: number): string => state([], activity, tMs, { players: { players: [{ steamId: BOB, observations: [{ tMs: 0, seq: 1, entity: 'a:0', name: 'bob' }, { tMs: 50_000, seq: 2, entity: 'a:1', name: 'bob' }] }] } });
  assert.equal(gone([event('left', BOB, 60_000)], 250_000), 'out of range 3:10');
  assert.equal(gone([event('disconnected', BOB, 60_000)], 250_000), 'offline 3:10');
  assert.equal(gone([event('died', BOB, 60_000)], 72_000), 'dead 0:12');
  assert.equal(gone([event('died', BOB, 60_000)], 200_000), 'out of range 2:20', 'he has come back somewhere else by now');
  assert.equal(gone([event('left', BOB, 10_000), event('left', BOB, 90_000)], 80_000), 'out of range', 'he was here again after the first row');
  assert.deepEqual(playerState(demo([], { players: { players: [] } }), BOB), { word: 'out of range', sinceMs: null, seen: false });
});

test('the next and the previous player are the neighbours in the list', () => {
  const s = demo([...RAID(), row(id(40), 'Carl', '25', dead), row(id(41), 'Dan', '25', flags(16)), row(id(42), 'Eve', '25')]);
  assert.deepEqual(shape(playerGroups(s))[0]![1], ['Zoe', 'Ann', 'bob', 'Carl', 'Dan', 'Eve']);
  const walk = (from: string, step: 1 | -1): string | null => neighbour(s, from, step);
  assert.equal(walk(REC, 1), ANN);
  assert.equal(walk(BOB, 1), id(42), 'the dead and the sleeping are left out');
  assert.equal(walk(id(42), 1), REC, 'the first one comes after the last one');
  for (const from of [REC, ANN, BOB, id(42)]) assert.equal(walk(walk(from, 1)!, -1), from, 'back is the way back');
  assert.equal(walk(id(40), -1), BOB, 'from a dead player to the one before him');
  assert.equal(walk(SOLO, 1), LONER);
  assert.equal(walk('5680', 1), null, 'nobody else is in this group');
  assert.equal(neighbour(s, REC, 1, entity => walkable(entity) && entity?.components.player?.steamId !== ANN), BOB);
});

test('a player who is away still has the neighbours of the clan', () => {
  const s = demo(RAID().filter(entry => entry.components.player!.steamId !== REC), { activity: [event('left', GONE, 50_000, '571')] });
  assert.equal(neighbour(s, REC, 1), BOB);
  assert.equal(neighbour(s, GONE, 1), ZED, 'Gone stands between Alice and Zed');
  assert.equal(neighbour(s, GONE, -1), ALICE);
});
