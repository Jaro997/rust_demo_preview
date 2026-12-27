import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { BROKEN, EffectCollector, effectOf, MAX_EFFECTS, type BrokenEntities } from '../../src/replay/effects.ts';
import { applyEvent, emptyState } from '../../src/replay/reducer.ts';
import type { AdvanceDelta, FxEvent, ReplayEvent, ReplayState, Snapshot, Vec3 } from '../../src/replay/types.ts';
import { resolvePoses } from '../../src/scene/poses.ts';
import { SnapshotStage } from '../../src/state/snapshotStage.ts';
import { entity, wall } from './sceneFixtures.ts';

const fx = (changes: Partial<FxEvent> = {}): FxEvent => ({
  kind: 'fx.event', tMs: 1000, seq: 9, pooledStringId: 7, pooledStringName: null, effectType: null, number: null, targetId: null,
  origin: null, normal: null, scale: null, bone: null, sourceSteamId: null, distanceOverride: null, sourceEntityId: null, ...changes,
});

function world(): ReplayState {
  const state = emptyState();
  const host = entity('1:0', wall, [10, 2, -5]), child = entity('2:3', wall, [1, 0.5, 2]);
  host.components.transform!.rotation = [20, 70, -35];
  child.components.transform = { ...child.components.transform!, space: 'parent-local', rotation: [-10, 200, 15] };
  child.components.parent = { networkId: '1', entity: '1:0', bone: 0 };
  for (const row of [host, child]) {
    state.entities.set(row.entity, row);
    const [network, generation] = row.entity.split(':');
    state.generations.set(network, Number(generation));
  }
  return state;
}

test('an effect on an entity gets the place that the scene gives it', () => {
  const state = world(), origin: Vec3 = [0.3, 1.2, -0.7];
  const poses = resolvePoses({ tMs: 0, afterSeq: 0, entities: [...state.entities.values()], chat: [], endpoints: [], activity: [], signals: [] }, () => {});
  for (const [targetId, key] of [['1', '1:0'], ['2', '2:3']] as const) {
    const effect = effectOf(fx({ targetId, origin, normal: [0, 0, 1] }), state);
    assert.equal(effect.entity, key);
    const { matrix } = poses.get(key)!, normal = new THREE.Vector3(0, 0, 1).transformDirection(matrix);
    const expected = [...new THREE.Vector3(...origin).applyMatrix4(matrix), ...normal];
    [...effect.position!, ...effect.normal!].forEach((value, i) => assert.ok(Math.abs(value - expected[i]) < 1e-9, `${key} ${i}: ${value} ${expected[i]}`));
  }
  const bare = effectOf(fx({ targetId: '1' }), state);
  assert.deepEqual([bare.position, bare.local], [[10, 2, -5], { position: [0, 0, 0], normal: null }], 'a place that is left out is zero');
});

test('an effect without a known entity has no place, and one in the world keeps its own', () => {
  const state = world();
  const lost = effectOf(fx({ targetId: '77', origin: [1, 2, 3] }), state);
  assert.deepEqual([lost.entity, lost.position], [null, null]);
  const free = effectOf(fx({ origin: [1, 2, 3], normal: [0, 1, 0], effectType: 1, scale: 300, sourceEntityId: '2' }), state);
  assert.deepEqual([free.position, free.normal, free.type, free.scale, free.source, free.local], [[1, 2, 3], [0, 1, 0], 1, 300, '2:3', null]);
});

test('the place is the one of the moment of the effect', () => {
  const collector = new EffectCollector(undefined, 500), state = emptyState();
  const row = entity('1:0', wall, [0, 0, 0]);
  const at = (x: number) => ({ ...row.components.transform!, position: [x, 0, 0] as Vec3 });
  const events: ReplayEvent[] = [
    { kind: 'entity.spawn', tMs: 0, seq: 0, entity: '1:0', components: { ...row.components, transform: at(1) } },
    fx({ tMs: 500, seq: 1, targetId: '1' }),
    fx({ tMs: 600, seq: 2, targetId: '1' }),
    { kind: 'entity.patch', tMs: 700, seq: 3, entity: '1:0', set: { transform: at(5) }, clear: [] },
    fx({ tMs: 800, seq: 4, targetId: '1' }),
    { kind: 'entity.remove', tMs: 900, seq: 5, entity: '1:0', rawMode: 0, reason: 'unknown' },
    fx({ tMs: 900, seq: 6, targetId: '1' }),
  ];
  for (const event of events) {
    applyEvent(state, event);
    collector.read(event, state);
  }
  assert.deepEqual(collector.take().map(effect => [effect.seq, effect.position?.[0] ?? null]), [[2, 1], [4, 5], [6, null]]);
});

test('an entity that breaks keeps its place and its directions', () => {
  const kept: BrokenEntities = new Map(), collector = new EffectCollector(kept), state = emptyState(), row = entity('1:0', wall, [0, 0, 0]);
  applyEvent(state, { kind: 'entity.spawn', tMs: 0, seq: 0, entity: '1:0', components: { ...row.components, transform: { ...row.components.transform!, position: [4, 5, 6], rotation: [0, 90, 0] } } });
  collector.readBefore({ kind: 'entity.remove', tMs: 900, seq: 5, entity: '1:0', rawMode: 0, reason: 'unknown' }, state);
  assert.equal(collector.take().length, 0, 'one that only leaves does not break');
  collector.readBefore({ kind: 'entity.remove', tMs: 900, seq: 6, entity: '1:0', rawMode: 1, reason: 'unknown' }, state);
  const [broken] = collector.take();
  assert.deepEqual([broken.type, broken.position, broken.normal], [BROKEN, [4, 5, 6], [0, 1, 0]]);
  assert.deepEqual(broken.ahead?.map(value => Math.round(value) + 0), [1, 0, 0]);
  const later = new EffectCollector(kept, 500), old = new EffectCollector(kept, 900);
  for (const next of [later, old]) next.readAgain({ kind: 'entity.remove', tMs: 900, seq: 6, entity: '1:0', rawMode: 1, reason: 'unknown' }, emptyState());
  assert.deepEqual([later.take(), old.take()], [[broken], []], 'a jump forward still has it');
});

test('the scene gets the effects of every step that it did not draw', () => {
  const stage = new SnapshotStage(), state = emptyState();
  const effects = (...seqs: number[]) => seqs.map(seq => effectOf(fx({ seq }), state));
  const rest = { afterSeq: 0, chat: [], endpoints: [], activity: [], signals: [] };
  const step = (...seqs: number[]): AdvanceDelta => ({ ...rest, tMs: 0, changed: [], removed: [], effects: effects(...seqs) });
  const taken = () => {
    const update = stage.takeSceneUpdate(), data: Snapshot | AdvanceDelta | undefined = update?.kind === 'full' ? update.snapshot : update?.delta;
    return data?.effects?.map(effect => effect.seq);
  };
  stage.applyFull({ ...rest, tMs: 0, entities: [], effects: effects(1) });
  stage.applyDelta(step(2));
  assert.deepEqual(taken(), [1, 2]);
  stage.applyDelta(step(3));
  stage.applyDelta(step());
  stage.applyDelta(step(4, 5));
  assert.deepEqual(taken(), [3, 4, 5]);
  stage.applyDelta(step(6));
  assert.deepEqual(taken(), [6]);
  stage.applyDelta(step(...Array.from({ length: MAX_EFFECTS + 5 }, (_, i) => i)));
  stage.applyDelta(step(9999));
  assert.equal(taken()?.length, MAX_EFFECTS);
});
