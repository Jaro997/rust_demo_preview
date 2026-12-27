import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { WorldDiff } from '../../src/scene/worldDiff.ts';
import type { AdvanceDelta, EntityState, Vec3 } from '../../src/replay/types.ts';
import { entity, player, snapshot, wall } from './sceneFixtures.ts';

function delta(changed: EntityState[] = [], removed: string[] = [], tMs = 0): AdvanceDelta {
  return { tMs, afterSeq: 1, changed, removed, chat: [], activity: [], signals: [], endpoints: [] };
}

function moved(row: EntityState, position: Vec3): EntityState {
  const copy = structuredClone(row);
  copy.components.transform = { ...copy.components.transform!, position };
  return copy;
}

test('a delta resolves affected poses and reports parent dependants', () => {
  const diff = new WorldDiff(() => {}, () => false);
  const host = entity('1:0', wall, [10, 0, 0]);
  const child = entity('2:0', wall, [0.5, 0, 0]);
  child.components.transform!.space = 'parent-local';
  child.components.parent = { networkId: '1', entity: '1:0', bone: 0 };
  diff.reset(snapshot([host, child]));

  assert.equal(diff.pose('2:0')!.matrix.elements[12], 10.5);

  const state = diff.apply(delta([moved(host, [20, 0, 0])], [], 100));
  assert.equal(state.recompute.has('2:0'), true, 'the child reads the moved host');
  assert.equal(diff.pose('2:0')!.matrix.elements[12], 20.5);
});

test('a parent row that returns with the same key moves its kept children', () => {
  const diff = new WorldDiff(() => {}, () => false);
  const host = entity('1:0', wall, [10, 0, 0]);
  const child = entity('2:0', wall, [0.5, 0, 0]);
  child.components.transform!.space = 'parent-local';
  child.components.parent = { networkId: '1', entity: '1:0', bone: 0 };
  diff.reset(snapshot([host, child]));

  diff.apply(delta([], ['1:0']));
  const state = diff.apply(delta([entity('1:0', wall, [30, 0, 0])]));
  assert.equal(state.recompute.has('2:0'), true, 'the child follows the parent that returns');
  assert.equal(diff.pose('2:0')!.matrix.elements[12], 30.5);
});

test('removed rows leave the row and pose caches', () => {
  const diff = new WorldDiff(() => {}, () => false);
  diff.reset(snapshot([entity('1:0', wall, [1, 0, 0])]));
  diff.apply(delta([], ['1:0']));
  assert.equal(diff.has('1:0'), false);
  assert.equal(diff.pose('1:0'), undefined);
});

test('a player who sits goes with the vehicle, however old the recorded place is', () => {
  const vehicle = entity('1:0', wall, [10, 0, 0]);
  const seat = entity('2:0', wall, [0, 1, 0.5]);
  seat.components.transform!.space = 'parent-local';
  seat.components.parent = { networkId: '1', entity: '1:0', bone: null };
  const pilot = entity('3:0', player, [7, 0, 0]);
  pilot.components.player = { steamId: '76561190000000001', name: 'Pilot' };
  pilot.components.equipment = { mountedId: '2', mountedEntity: '2:0', underwear: null, respawnId: null };
  const diff = new WorldDiff(() => {}, () => false, undefined, () => ({ at: new THREE.Matrix4().makeTranslation(0, 0, 0.25), eyes: new THREE.Matrix4().makeTranslation(0, 1.25, 0) }));
  const place = (): number[] => diff.pose('3:0')!.matrix.elements.slice(12, 15);
  diff.reset(snapshot([pilot, vehicle, seat]));
  assert.deepEqual(place(), [10, 1, 0.75]);
  assert.deepEqual(diff.pose('3:0')!.seat!.eyes!.elements.slice(12, 15), [10, 2.25, 0.5]);

  const state = diff.apply(delta([moved(vehicle, [20, 0, 0])], [], 100));
  assert.equal(state.recompute.has('3:0'), true);
  assert.deepEqual(place(), [20, 1, 0.75]);

  const out = structuredClone(pilot);
  out.components.equipment!.mountedEntity = null;
  diff.apply(delta([out], [], 200));
  assert.deepEqual(place(), [7, 0, 0], 'on foot the recorded place counts');
  assert.equal(diff.apply(delta([moved(vehicle, [30, 0, 0])], [], 300)).recompute.has('3:0'), false);
});

test('far movements rest between two pictures, but not at their end', () => {
  const diff = new WorldDiff(() => {}, () => false);
  const rows = [entity('1:0', wall, [0, 0, 0]), entity('2:0', wall, [500, 0, 0])];
  const go = (key: string, x: number) => ({ entity: key, fromMs: 0, toMs: 100, from: { position: [x, 0, 0], rotation: [0, 0, 0], space: 'world' }, to: { position: [x + 1, 0, 0], rotation: [0, 0, 0], space: 'world' } });
  diff.reset(snapshot(rows));
  diff.nearby = ([x]) => x < 150;
  diff.apply({ ...delta([], [], 200), endpoints: [go('1:0', 0), go('2:0', 500)] } as AdvanceDelta, undefined, 0);
  const at = (key: string): number => Math.round(diff.pose(key)!.matrix.elements[12] * 100) / 100;
  diff.apply(delta([], [], 200), undefined, 50, true);
  assert.deepEqual([at('1:0'), at('2:0')], [0.5, 500], 'only the near one moves');
  diff.apply(delta([], [], 200), undefined, 60);
  assert.deepEqual([at('1:0'), at('2:0')], [0.6, 500.6]);
  assert.ok(diff.apply(delta([], [], 200), undefined, 150, true).recompute.has('2:0'), 'the end of a movement is never missed');
});
