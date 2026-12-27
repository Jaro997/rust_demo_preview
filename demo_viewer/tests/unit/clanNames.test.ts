import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clanName, firstMembers, groupTitle, loadClanNames, nameClan, parseClanNames } from '../../src/state/clanNames.ts';
import { getSnapshot } from '../../src/state/store.ts';
import type { PlayerGroup } from '../../src/state/players.ts';
import type { EntityState, PlayerCatalog } from '../../src/replay/types.ts';

const id = (last: number): string => `7656119000000000${last}`;
const player = (steamId: string, name: string, clanId: string | null): [string, EntityState] =>
  [steamId, { entity: `${steamId}:0`, components: { network: { prefabId: null, group: null }, player: { steamId, name }, affiliation: { clanId, teamId: null } } }];
const seen = (...order: string[]): PlayerCatalog => ({ players: order.map((steamId, seq) => ({ steamId, observations: [{ tMs: 0, seq, entity: `${steamId}:0`, name: steamId }] })) });

const own = (clanId: string | null, isRecorder: boolean): PlayerGroup =>
  ({ key: 'own', kind: 'own', clanId, rows: [{ steamId: id(1), name: 'P', color: '', state: null, held: null, isRecorder, foundById: false }] });

test('a clan is called after the member whom the demo showed first', () => {
  const active = new Map([player(id(1), 'late', '7'), player(id(2), 'outcast', '7'), player(id(3), 'alone', null), player('5680', 'Scientist', '8')]);
  const first = firstMembers(new Map(), { active, players: seen(id(2), id(1), id(3)), activity: [], recorderId: null });
  assert.deepEqual([...first], [['7', 'outcast']]);
  assert.equal(firstMembers(first, { active: new Map([player(id(1), 'late', '7')]), players: seen(id(1)), activity: [], recorderId: null }), first, 'the name stays when he is gone');
  const own = { active: new Map([player(id(4), 'mate', '25'), player(id(5), 'Runner21', '25')]), players: seen(id(4), id(5)), activity: [], recorderId: id(5) };
  assert.deepEqual([...firstMembers(first, own)], [['7', 'outcast'], ['25', 'Runner21']]);
});

test('a first member who has left before still gives the name', () => {
  const s = { active: new Map([player(id(1), 'late', '7')]), players: seen(id(2), id(1)), activity: [{ tMs: 5, seq: 5, kind: 'left' as const, steamId: id(2), name: null, clanId: '7' }], recorderId: null };
  assert.deepEqual([...firstMembers(new Map(), s)], [['7', id(2)]]);
});

test('an own name replaces the usual one until it is empty again', () => {
  const s = (): Parameters<typeof clanName>[0] => ({ clanNames: getSnapshot().clanNames, clanFirst: new Map([['571', 'outcast']]) });
  assert.equal(clanName(s(), '571'), 'Clan of outcast');
  assert.equal(clanName(s(), '9'), 'Clan 9', 'nobody of it was here yet');
  nameClan('571', '  Northside ');
  assert.equal(clanName(s(), '571'), 'Northside');
  assert.equal(groupTitle(s(), own('571', false), 'Runner21'), 'Northside');
  nameClan('571', ' ');
  assert.equal(groupTitle(s(), own('571', false), 'Runner21'), 'Runner21 and clan');
  assert.equal(groupTitle(s(), own(null, false), 'Runner21'), 'Runner21 and team');
  assert.equal(groupTitle(s(), own(null, true), 'Runner21'), 'Runner21', 'nobody else is in the team');
});

test('stored names survive, damaged ones are left out', () => {
  assert.deepEqual([...parseClanNames('{"savedAt":1,"names":{"571":"Northside","0":"x","7":5,"8":" "}}')], [['571', 'Northside']]);
  for (const text of [null, '', '[', '{"571":"Northside"}', 'null', '3']) assert.equal(parseClanNames(text).size, 0);
  assert.equal(loadClanNames().size, 0);
});
