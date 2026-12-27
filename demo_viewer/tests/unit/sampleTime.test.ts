import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MAX_SHIFT_MS, shiftOf, type Timed } from '../../src/replay/sampleTime.ts';
import type { Transform, Vec3 } from '../../src/replay/types.ts';

const STEP = 100, SPEED = 0.0055;
/** Noise of the arrival, in milliseconds. */
const NOISE = [0, 25, -20, 10, -30, 30, 5, -25, 20, -10, 15, -15, 28, -5, 0, 22, -18, 8];
const place = (position: Vec3, changes: Partial<Transform> = {}): Transform => ({ position, rotation: [0, 0, 0], space: 'unverified', positionSource: 'entity-position', rotationSource: 'entity-position', segment: 1, discontinuity: false, ...changes });
/** A run whose samples arrive too early or late. */
const track = (at: (tMs: number, i: number) => Vec3 | Transform, noise: readonly number[] = NOISE): Timed[] =>
  noise.map((late, i) => { const where = at(i * STEP, i); return { sample: { tMs: i * STEP + late, transform: Array.isArray(where) ? place(where) : where as Transform } }; });
const times = (all: readonly Timed[], shots?: number[]): number[] => all.map(({ sample }, i) => sample!.tMs + shiftOf(all, i, shots));
const kept = (all: readonly Timed[], from: number, to: number): void => { for (let i = from; i <= to; i++) assert.equal(shiftOf(all, i), 0, `sample ${i}`); };
const even = (tMs: number): Vec3 => [tMs * SPEED, 3, 0];

test('the samples of an even run move to even times', () => {
  const run = track(even), moved = times(run), middle = (list: readonly number[]): number[] => list.slice(5, 13);
  const error = (list: readonly number[]): number => Math.hypot(...middle(list.map((tMs, i) => tMs - i * STEP)));
  assert.ok(error(moved) < error(run.map(({ sample }) => sample!.tMs)) / 2.5);
  // The ends of a run stay.
  kept(run, 0, 2);
  kept(run, NOISE.length - 3, NOISE.length - 1);
});

test('no sample moves further than allowed or past another one', () => {
  const wild = track(even, NOISE.map((late, i) => i % 2 ? 48 : -48 + late / 20)), moved = times(wild);
  wild.forEach((_, i) => { assert.ok(Math.abs(shiftOf(wild, i)) <= MAX_SHIFT_MS); });
  for (let i = 1; i < moved.length; i++) assert.ok(moved[i] > moved[i - 1]);
});

test('nothing moves where the run is not even', () => {
  const half = 9 * STEP;
  kept(track(tMs => [Math.min(tMs, half) * SPEED, 0, 0]), 6, 12);
  kept(track(tMs => [Math.min(tMs, half) * SPEED, 0, Math.max(tMs - half, 0) * SPEED]), 7, 11);
  kept(track(tMs => [tMs * SPEED, tMs === half ? 1.2 : 0, 0]), 7, 11);
  kept(track(tMs => [tMs * SPEED, -Math.max(tMs - half, 0) * 0.01, 0]), 8, 16);
  kept(track((tMs, i) => place(even(tMs), { discontinuity: i === 9 })), 7, 10);
  kept(track(tMs => [tMs * 0.0005, 0, 0]), 0, 17);
  kept(track(tMs => [tMs * (tMs < half ? 0.0055 : 0.002) + (tMs < half ? 0 : half * 0.0035), 0, 0]), 9, 9);
});

test('a player who fires keeps the recorded times', () => {
  const run = track(even), shots = [8 * STEP], moved = times(run, shots);
  assert.equal(moved[8], run[8].sample!.tMs);
  assert.ok(Math.abs(shiftOf(track(even), 7)) > Math.abs(shiftOf(run, 7, shots)));
});
