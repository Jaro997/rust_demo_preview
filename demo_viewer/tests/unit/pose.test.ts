import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { endpointPosition, endpointRotation, endpointRun, poseEndpoint, type PoseSample } from '../../src/replay/pose.ts';
import { paceAt } from '../../src/replay/pace.ts';
import { PoseWindow } from '../../src/replay/poseWindow.ts';
import { emptyState } from '../../src/replay/reducer.ts';
import type { EntityState, PatchEvent, PoseEndpoint, ReplayEvent, Transform, Vec3 } from '../../src/replay/types.ts';
import { WorldDiff } from '../../src/scene/worldDiff.ts';

const at = (x: number, changes: Partial<Transform> = {}): Transform => ({ position: [x, 0, 0], rotation: [0, 0, 0], space: 'unverified', positionSource: 'entity-position', rotationSource: 'entity-position', segment: 1, discontinuity: false, ...changes });
const sample = (tMs: number, transform: Transform): PoseSample => ({ tMs, transform });

test('a player in an unverified space moves between two samples', () => {
  const move = poseEndpoint('1:0', at(0), 100, sample(180, at(0.4)));
  assert.ok(move);
  assert.deepEqual([move.fromMs, move.toMs], [100, 180]);
  assert.equal(endpointPosition(move, 100)[0], 0);
  assert.equal(endpointPosition(move, 180)[0], 0.4);
  const middle = endpointPosition(move, 140)[0];
  assert.ok(middle > 0.1 && middle < 0.3, String(middle));
});

test('the speed does not jump at a recorded position, and no curve leaves the recorded range', () => {
  const samples = [0, 0.5, 0.8, 1.6, 1.6, 1.1].map((x, i) => sample(i * 80, at(x)));
  const moves: PoseEndpoint[] = [];
  for (let i = 0; i + 1 < samples.length; i++) {
    const move = poseEndpoint('1:0', samples[i].transform, samples[i].tMs, samples[i + 1], samples[i - 1], samples[i + 2]);
    if (move) moves.push(move);
  }
  for (const move of moves) {
    const [a, b] = [move.from.position![0]!, move.to.position![0]!];
    for (let t = move.fromMs; t <= move.toMs; t += 4) {
      const [x] = endpointPosition(move, t);
      assert.ok(x >= Math.min(a, b) - 1e-9 && x <= Math.max(a, b) + 1e-9, `${x} outside ${a}..${b}`);
    }
  }
  assert.deepEqual(moves[1].fromVelocity, moves[0].toVelocity);
  assert.deepEqual(moves[2].fromVelocity, moves[1].toVelocity);
});

test('a teleport and a respawn stay jumps', () => {
  assert.equal(poseEndpoint('1:0', at(0), 100, sample(180, at(60))), null);
  assert.equal(poseEndpoint('1:0', at(0), 0, sample(5000, at(10))), null, 'after a long pause');
  assert.equal(poseEndpoint('1:0', at(0), undefined, sample(180, at(0.4))), null, 'after a parent change');
  assert.equal(poseEndpoint('1:0', at(0), 100, sample(180, at(0.4, { discontinuity: true }))), null, 'marked jump');
});

test('a start after a pause is short, and a server pause in a run is crossed at running speed', () => {
  const start = poseEndpoint('1:0', at(0), 0, sample(5000, at(0.3)));
  assert.equal(start?.fromMs, 4900);
  const run = poseEndpoint('1:0', at(0.4), 80, sample(680, at(3.4)), sample(0, at(0)));
  assert.deepEqual([run?.fromMs, run?.toMs], [80, 680]);
});

test('a rocket moves from its spawn on', () => {
  const spawn = at(0, { positionSource: 'base-entity', rotationSource: 'base-entity', segment: 0 });
  assert.ok(poseEndpoint('1:0', spawn, 0, sample(60, at(2.4, { segment: 1, discontinuity: true }))));
});

test('poses behind the state follow the earlier movement', () => {
  const row = (x: number): EntityState => ({ entity: '1:0', components: { network: { prefabId: null, group: null }, transform: at(x) } });
  const move = (fromMs: number, a: number, b: number): PoseEndpoint => ({ entity: '1:0', fromMs, toMs: fromMs + 100, from: at(a), to: at(b) });
  const rest = { chat: [], activity: [], signals: [], removed: [] }, diff = new WorldDiff(() => {}, () => false);
  const x = (): number => new THREE.Vector3().setFromMatrixPosition(diff.pose('1:0')!.matrix).x;
  diff.reset({ tMs: 50, afterSeq: 0, entities: [row(0)], endpoints: [move(0, 0, 1)], chat: [], activity: [], signals: [] });
  assert.equal(x(), 0.5);
  diff.apply({ ...rest, tMs: 120, afterSeq: 1, changed: [row(1)], endpoints: [move(100, 1, 3)] }, undefined, 80);
  assert.ok(Math.abs(x() - 0.8) < 1e-9, 'the state is at 120 ms, the picture at 80 ms');
  diff.apply({ ...rest, tMs: 160, afterSeq: 1, changed: [], endpoints: [move(100, 1, 3)] }, undefined, 150);
  assert.equal(x(), 2);
  diff.apply({ ...rest, tMs: 260, afterSeq: 2, changed: [row(3)], endpoints: [] }, undefined, 190);
  assert.ok(Math.abs(x() - 2.8) < 1e-9);
  diff.apply({ ...rest, tMs: 280, afterSeq: 2, changed: [], endpoints: [] }, undefined, 240);
  assert.equal(x(), 3);
  assert.equal(diff.moving, false);
});

test('a new parent ends the movement in the old one', () => {
  const position: Vec3 = [5, 0, 0], diff = new WorldDiff(() => {}, () => false);
  const row = (parent: string | null): EntityState => ({ entity: '1:0', components: { network: { prefabId: null, group: null }, transform: { ...at(0), position }, ...(parent ? { parent: { networkId: '2', entity: parent, bone: null } } : {}) } });
  diff.reset({ tMs: 50, afterSeq: 0, entities: [row(null)], endpoints: [{ entity: '1:0', fromMs: 0, toMs: 100, from: at(0), to: at(1) }], chat: [], activity: [], signals: [] });
  diff.apply({ tMs: 90, afterSeq: 1, changed: [row('2:0')], removed: [], endpoints: [], chat: [], activity: [], signals: [] }, undefined, 60);
  assert.equal(new THREE.Vector3().setFromMatrixPosition(diff.pose('1:0')!.matrix).x, 5);
});

test('without smoothing every recorded position shows at once', () => {
  const row = (x: number): EntityState => ({ entity: '1:0', components: { network: { prefabId: null, group: null }, transform: at(x) } });
  const endpoints: PoseEndpoint[] = [{ entity: '1:0', fromMs: 0, toMs: 100, from: at(0), to: at(1) }], diff = new WorldDiff(() => {}, () => false);
  const x = (): number => new THREE.Vector3().setFromMatrixPosition(diff.pose('1:0')!.matrix).x;
  diff.reset({ tMs: 50, afterSeq: 0, entities: [row(0)], endpoints, chat: [], activity: [], signals: [] });
  assert.equal(x(), 0.5);
  assert.equal(diff.setSmooth(false), true);
  diff.apply({ tMs: 50, afterSeq: 0, changed: [], removed: [], endpoints, chat: [], activity: [], signals: [] });
  assert.equal(x(), 0);
  diff.apply({ tMs: 110, afterSeq: 1, changed: [row(1)], removed: [], endpoints: [], chat: [], activity: [], signals: [] }, undefined, 80);
  assert.equal(x(), 1);
  diff.setSmooth(true);
  diff.apply({ tMs: 120, afterSeq: 1, changed: [], removed: [], endpoints: [{ entity: '1:0', fromMs: 100, toMs: 200, from: at(1), to: at(2) }], chat: [], activity: [], signals: [] }, undefined, 150);
  assert.equal(x(), 1.5);
});

/** The movements at a time, read anew or after all earlier times. */
async function movesAt(events: readonly ReplayEvent[], times: readonly number[]): Promise<PoseEndpoint[]> {
  const index = { path: 'all', bytes: 0, records: events.length, firstSeq: 0, lastSeq: events.length - 1, firstTMs: 0, lastTMs: events.at(-1)!.tMs };
  const window = new PoseWindow({ manifest: { events: [index] } as never, events: () => Promise.resolve([...events]) });
  let moves: PoseEndpoint[] = [];
  for (const target of times) moves = await window.at({ ...emptyState(), afterSeq: events.filter(event => event.tMs <= target).length - 1 }, target, new AbortController().signal);
  return moves;
}
const patches = (rows: readonly (readonly [tMs: number, transform: Transform])[]): PatchEvent[] =>
  rows.map(([tMs, transform], seq) => ({ tMs, seq, kind: 'entity.patch', entity: '1:0', set: { transform }, clear: [] }));

test('a packet that repeats the last place does not stop a run', async () => {
  const run = patches([[0, at(0)], [100, at(0.5)], [110, at(0.5, { rotationSource: 'base-entity' })], [200, at(1)], [300, at(1.5)]]);
  for (const target of [105, 115, 150]) {
    const [move] = await movesAt(run, [target]);
    assert.deepEqual([move.fromMs, move.toMs], [100, 200]);
    assert.ok(Math.abs(move.fromVelocity![0] - 0.005) < 1e-9, 'the speed goes on');
    assert.deepEqual(await movesAt(run, [20, 90, target]), [move], 'the way to a time does not matter');
  }
});

test('the view of the recording player belongs to the tick before it', async () => {
  const tick = (x: number, yaw: number): Transform => at(x, { positionSource: 'player-tick', rotation: [0, yaw, 0] });
  const run = patches([[0, tick(0, 0)], [3, tick(0, 10)], [60, tick(0.3, 10)], [90, tick(0.3, 20)], [120, tick(0.6, 20)], [122, tick(0.6, 30)], [180, tick(0.9, 30)]]);
  const [move] = await movesAt(run, [70]);
  assert.deepEqual([move.fromMs, move.toMs], [60, 120]);
  assert.deepEqual([move.from.rotation, move.to.rotation], [[0, 20, 0], [0, 30, 0]]);
  assert.ok(Math.abs(move.fromVelocity![0] - 0.005) < 1e-9);
});

test('a turn is smooth through the samples and takes the short way', async () => {
  const run = patches([[0, at(0, { rotation: [0, 330, 0] })], [100, at(0.5, { rotation: [5, 350, 1e-6] })], [200, at(1, { rotation: [10, 10, 0] })], [300, at(1.5, { rotation: [10, 15, 0] })]]);
  const [first] = await movesAt(run, [150]), [second] = await movesAt(run, [250]);
  assert.deepEqual(endpointRotation(first, 100), [5, 350, 0]);
  assert.deepEqual(endpointRotation(first, 200), [10, 370, 0]);
  assert.deepEqual(first.turn!.to, second.turn!.from, 'the speed goes on');
  assert.equal(first.turn!.to[0], 0, 'the pitch does not swing past its end');
  assert.ok(Math.abs(first.turn!.from[1] - 0.2) < 1e-9);
  const [leaning] = await movesAt(patches([[0, at(0, { rotation: [0, 0, 5] })], [100, at(1, { rotation: [0, 9, 0] })]]), [50]);
  assert.equal(endpointRotation(leaning, 50), null);
});

test('the speed of a run does not swing with the times of its samples', () => {
  const run = [0, 110, 170, 330, 390, 520, 600].map((tMs, i) => ({ sample: { tMs, transform: at(i * 0.55) } }));
  assert.ok(Math.abs(paceAt(run, 3) - 0.0055) < 0.0003);
  const stop = [...run, { sample: { tMs: 700, transform: at(3.31) } }, { sample: { tMs: 800, transform: at(3.31) } }];
  assert.ok(paceAt(stop, 6) > 0.005, 'the rest after a run does not count');
  assert.equal(paceAt(stop, 8), 0);
  assert.equal(paceAt([{ sample: null }, run[1]], 1), 0);
});

test('samples that come at once and a change of the space are no speed', () => {
  const track = (...samples: [tMs: number, x: number][]) => samples.map(([tMs, x]) => ({ sample: { tMs, transform: at(x) } }));
  const burst = track([0, 0], [252, 0], [253, 0.23], [254, 0.5]);
  for (let i = 0; i < burst.length; i++) assert.ok(paceAt(burst, i) <= 0.005, `sample ${i}: ${paceAt(burst, i)}`);
  const mounted = track([0, 0], [60, 0.3], [120, 0.6], [165, 2100], [225, 2100.3]);
  for (let i = 0; i < mounted.length; i++) assert.ok(paceAt(mounted, i) < 0.006, `sample ${i}: ${paceAt(mounted, i)}`);
});

test('a run follows the curve with an even speed', () => {
  const move: PoseEndpoint = { entity: '1:0', fromMs: 0, toMs: 100, from: at(0), to: at(1), fromVelocity: [0, 0, 0], toVelocity: [0.02, 0, 0], pace: [5, 6] };
  assert.deepEqual(endpointRun(move, 0), [5, 0, 0]);
  const middle = endpointRun(move, 50)!;
  assert.ok(Math.abs(middle[0] - 5.5) < 1e-9);
  assert.equal(endpointRun(move, -10), null);
  const { pace: _, ...other } = move;
  assert.equal(endpointRun(other, 50), null);
});

test('a runner moves evenly, whichever way playback came, but not on something else', async () => {
  const run = patches([0, 125, 180, 310, 370, 530, 605, 675, 820, 890, 1015, 1085, 1228, 1295, 1400].map((tMs, i) => [tMs, at(i * 0.55)] as const));
  const parts = (parent: string | null) => async (times: readonly number[]): Promise<PoseEndpoint[]> => {
    const index = { path: 'all', bytes: 0, records: run.length, firstSeq: 0, lastSeq: run.length - 1, firstTMs: 0, lastTMs: 1400 };
    const window = new PoseWindow({ manifest: { events: [index] } as never, events: () => Promise.resolve([...run]) });
    const player: EntityState = { entity: '1:0', components: { network: { prefabId: null, group: null }, player: { steamId: '1', name: null }, parent: { networkId: null, entity: parent, bone: null } } };
    let moves: PoseEndpoint[] = [];
    for (const target of times) moves = await window.at({ ...emptyState(), entities: new Map([['1:0', player]]), afterSeq: run.filter(event => event.tMs <= target).length - 1 }, target, new AbortController().signal);
    return moves;
  };
  const free = parts(null), carried = parts('2:0');
  const raw = new Set(run.map(({ tMs }) => tMs));
  let last = 0, moved = 0;
  for (let target = 5; target < 1395; target += 10) {
    const [move] = await free([target]);
    assert.ok(move.fromMs <= target && target <= move.toMs, `a movement covers ${target}`);
    assert.deepEqual(await free([target - 300, target - 40, target - 10, target].filter(tMs => tMs >= 0)), [move]);
    const place = endpointPosition(move, target)[0];
    assert.ok(place >= last);
    last = place;
    if (!raw.has(move.toMs)) moved++;
    const [still] = await carried([target]);
    assert.ok(raw.has(still.toMs) && raw.has(still.fromMs));
  }
  assert.ok(moved > 30);
});
