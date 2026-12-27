import assert from 'node:assert/strict';
import { test } from 'node:test';
import { beforeDeath, deathAt, deathsNear, markColumns, playerDeaths } from '../../src/state/deathMarks.ts';
import type { ActivityEvent } from '../../src/replay/types.ts';

const ME = '76561190000000001', MATE = '76561190000000002', FOE = '76561190000000003';
const row = (tMs: number, steamId: string, name: string, clanId: string | null, kind = 'died'): ActivityEvent =>
  ({ seq: tMs, tMs, steamId, name, clanId, kind }) as unknown as ActivityEvent;
const rows = [
  row(100, FOE, 'Dex', '9'), row(100, MATE, 'Ann', '7'), row(500, FOE, 'Dex', '9'), row(500, '5680', 'Scientist', '0'),
  row(700, FOE, 'Dex', '9', 'left'), row(1000, ME, 'Me', null),
];
const deaths = playerDeaths(rows);

test('only deaths of players get a mark', () => {
  assert.deepEqual(deaths.map(death => death.tMs), [100, 100, 500, 1000]);
});

test('every mark stays on the track, and two deaths on one pixel are one mark', () => {
  assert.deepEqual(markColumns(deaths, 1000, 100), [9, 49, 98]);
  assert.deepEqual(markColumns([row(0, ME, 'Me', null)], 1000, 100), [0]);
  assert.deepEqual(markColumns(deaths, 0, 100), []);
});

test('a click hits the nearest mark within reach', () => {
  assert.equal(deathAt(deaths, 480, 30)?.tMs, 500);
  assert.equal(deathAt(deaths, 480, 10), null);
  assert.equal(deathAt(deaths, 760, 500)?.tMs, 1000);
});

test('a jump to a death lands 5 s before it, but not before the demo', () => {
  assert.equal(beforeDeath(1_070_000), 1_065_000);
  assert.equal(beforeDeath(3000), 0);
});

test('the text names who died near the pointer, each one once', () => {
  assert.equal(deathsNear(deaths, 505, 10), 'Dex died');
  assert.equal(deathsNear(deaths, 105, 10), 'Dex and Ann died');
  assert.equal(deathsNear(deaths, 550, 500), 'Dex, Ann, and Me died');
  assert.equal(deathsNear(deaths, 300, 10), '');
  const crowd = ['a', 'b', 'c', 'd', 'e', 'f'].map((name, i) => row(i, FOE, name, null));
  assert.equal(deathsNear(crowd, 0, 10), 'a, b, c, d, and 2 more died');
});
