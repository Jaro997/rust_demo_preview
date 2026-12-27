// The view of a player who shoots: kicks vanish, turns stay.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { calmLook, shotShare } from '../../src/replay/calmLook.ts';
import { endpointCalm, endpointRotation, poseEndpoint, type PoseSample } from '../../src/replay/pose.ts';
import { PoseWindow } from '../../src/replay/poseWindow.ts';
import { emptyState } from '../../src/replay/reducer.ts';
import type { EntityState, PoseEndpoint, ReplayEvent, Transform } from '../../src/replay/types.ts';
import { WorldObjects } from '../../src/scene/worldObjects.ts';
import { Assets, catalog, entity, player, snapshot, tick } from './sceneFixtures.ts';

const STEP = 50;
/** One recorded view every 50 ms. */
const track = (angles: (tMs: number) => readonly [number, number], count = 61): { sample: PoseSample }[] => Array.from({ length: count }, (_, i) => {
  const [pitch, yaw] = angles(i * STEP);
  const transform: Transform = { position: [0, 0, 0], rotation: [pitch, yaw, 0], space: 'world', positionSource: 'entity-position', rotationSource: 'entity-position', segment: 1, discontinuity: false };
  return { sample: { tMs: i * STEP, transform } };
});
/** The calm view at each sample. */
const calmOf = (entries: { sample: PoseSample }[], shots: number[]): [number, number][] => entries.map(({ sample }, i) => {
  const [pitch, yaw] = calmLook(entries, i, shots) ?? [0, 0], [x, y] = sample.transform.rotation!;
  return [x! + pitch, y! + yaw];
});
const largestStep = (values: number[]): number => Math.max(...values.slice(1).map((value, i) => Math.abs(value - values[i])));

test('the kick of one shot vanishes', () => {
  // Up by six degrees at once, and back within 150 ms.
  const kick = (tMs: number): number => { const after = tMs - 1500; return after < 0 || after > 150 ? 0 : -6 * (1 - after / 150); };
  const entries = track(tMs => [kick(tMs), 20]), calm = calmOf(entries, [1490]).map(([pitch]) => pitch);
  assert.ok(largestStep(entries.map(({ sample }) => sample.transform.rotation![0]!)) >= 4);
  assert.ok(Math.max(...calm.map(Math.abs)) < 0.3, String(Math.max(...calm.map(Math.abs))));
});

test('the zigzag of a spray becomes a calm way with the same middle', () => {
  const shots = Array.from({ length: 16 }, (_, i) => 800 + i * 100);
  const entries = track(tMs => [10 + (tMs > 750 && tMs < 2350 && tMs % 100 === 0 ? -1.2 : 0), tMs > 750 && tMs < 2350 ? tMs % 200 === 0 ? 0.6 : -0.3 : 0]);
  const calm = calmOf(entries, shots);
  assert.ok(largestStep(calm.map(([pitch]) => pitch)) < 0.35, String(largestStep(calm.map(([pitch]) => pitch))));
  for (const [pitch, yaw] of calm) assert.ok(pitch > 8.7 && pitch <= 10.01 && Math.abs(yaw) < 0.6);
});

test('a quick turn to another target while shooting is neither late nor cut', () => {
  const turn = (tMs: number): number => Math.max(0, Math.min(1, (tMs - 1400) / 200)) * 90;
  const calm = calmOf(track(tMs => [0, turn(tMs)]), Array.from({ length: 20 }, (_, i) => 600 + i * 100));
  calm.forEach(([, yaw], i) => { assert.ok(Math.abs(yaw - turn(i * STEP)) <= 2.001, `${yaw} is not ${turn(i * STEP)}`); });
  assert.ok(Math.abs(calm[30][1] - 45) < 0.01, 'its middle comes at the same moment');
});

test('without a shot nearby the recorded view stays as it is', () => {
  const entries = track(tMs => [tMs % 100 ? 3 : 0, 0]);
  assert.ok(entries.every((_, i) => calmLook(entries, i, []) === null));
  assert.equal(calmLook(entries, 10, [2500]), null, 'the shot is far away');
  assert.notEqual(calmLook(entries, 50, [2500]), null);
});

test('it comes and goes around a shot, not at once', () => {
  const at = (after: number): number => shotShare(5000 + after, [5000]);
  assert.deepEqual([at(-400), at(-300), at(-100), at(0), at(400), at(550), at(700), at(900)], [0, 0, 1, 1, 1, 0.5, 0, 0]);
  assert.equal(shotShare(100, []), 0);
});

test('never far from the recorded view', () => {
  const calm = calmOf(track(tMs => [tMs === 1500 ? -40 : 0, tMs === 1500 ? 30 : 0]), [1490]);
  assert.deepEqual(calm[30], [-30, 28]);
});

const calmAt = (tMs: number, shots: number[]): number | null => {
  const entries = track(time => [time === 1500 ? -6 : 0, 0]), before = Math.floor(tMs / STEP);
  const calm = [-1, 0, 1, 2].map(i => calmLook(entries, before + i, shots)) as never;
  const [a, b, c, d] = [-1, 0, 1, 2].map(i => entries[before + i].sample);
  const move = poseEndpoint('1:0', b.transform, b.tMs, c, a, d, calm)!;
  assert.ok(Math.abs(endpointRotation(move, 1500)![0] + 6) < 1e-9, 'the body keeps the recorded view');
  return endpointCalm(move, tMs)?.[0] ?? null;
};

test('between two samples the calm view is a curve without a jump', () => {
  const before = calmAt(1499.9, [1490])!, after = calmAt(1500.1, [1490])!;
  assert.ok(Math.abs(before) < 0.3 && Math.abs(before - after) < 0.01, `${before} and ${after}`);
});

/** A player whose view kicks up at 1500 ms, with the shot for it. */
async function shooting(times: number[]): Promise<PoseEndpoint[]> {
  const rows = track(tMs => [tMs === 1500 ? -6 : 0, 90]).map(({ sample: { tMs, transform } }) => ({ tMs, kind: 'entity.patch' as const, entity: '1:0', set: { transform }, clear: [] }));
  const shot = { tMs: 1490, kind: 'signal.event', signal: 0, player: '1:0' };
  const events = [...rows.filter(({ tMs }) => tMs < 1490), shot, ...rows.filter(({ tMs }) => tMs >= 1490)].map((row, seq) => ({ ...row, seq })) as unknown as ReplayEvent[];
  const index = { firstSeq: 0, lastSeq: events.length - 1, firstTMs: 0, lastTMs: events.at(-1)!.tMs, count: events.length };
  const window = new PoseWindow({ manifest: { events: [index] } as never, events: () => Promise.resolve([...events]) });
  const person: EntityState = { entity: '1:0', components: { network: { prefabId: player, group: null }, player: { steamId: '1', name: null } } };
  let moves: PoseEndpoint[] = [];
  for (const target of times) moves = await window.at({ ...emptyState(), entities: new Map([['1:0', person]]), afterSeq: events.filter(event => event.tMs <= target).length - 1 }, target, new AbortController().signal);
  return moves;
}

test('the window knows the calm view before the shot falls, and only around it', async () => {
  const calm = async (...times: number[]): Promise<number | null> => { const [move] = await shooting(times); return (move && endpointCalm(move, times.at(-1)!)?.[0]) ?? null; };
  assert.equal(await calm(1000), null);
  assert.ok(Math.abs((await calm(1499))!) < 0.4);
  assert.equal(await calm(2400), null);
  assert.equal(await calm(1200, 1300, 1460, 1499), await calm(1499), 'the way to a time does not matter');
});

test('the line is calm, and the body and the player view keep the recorded direction', async () => {
  const world = new WorldObjects(new THREE.Group(), catalog, new Assets()), [move] = await shooting([1499]);
  const person = entity('1:0', player, [0, 0, 0]);
  person.components.player = { steamId: '1', name: null };
  person.components.transform = move.from;
  world.setSnapshot({ ...snapshot([person]), tMs: 1499, endpoints: [move] });
  await tick();
  const eye = new THREE.Vector3(), way = new THREE.Vector3(), pitchOf = (y: number): number => THREE.MathUtils.radToDeg(Math.asin(y));
  assert.equal(world.lookOf('1:0', eye, way), true);
  const [x, y] = world.playerView('1:0')!.direction!;
  assert.ok(Math.abs(pitchOf(y) + endpointRotation(move, 1499)![0]) < 1e-3 && pitchOf(y) > 5, `${pitchOf(y)}`);
  assert.ok(Math.abs(pitchOf(way.y) + endpointCalm(move, 1499)![0]) < 1e-3, `${pitchOf(way.y)}`);
  assert.ok(x < -0.99 && way.x < -0.99, 'both look to the same side');
  world.dispose();
});
