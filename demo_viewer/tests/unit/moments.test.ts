import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runCommand } from '../../src/state/commands/index.ts';
import type { JumpTarget } from '../../src/state/jump.ts';
import { marks } from '../../src/state/marks.ts';
import { explosionMoments, momentFrom, momentsOf } from '../../src/state/moments.ts';
import { ReplayUI } from '../../src/state/replayUi.ts';
import { clearMessage, slot } from '../../src/state/slot.ts';
import { initialUiState, update } from '../../src/state/store.ts';
import type { ActivityEvent } from '../../src/replay/types.ts';
import { RAIDS } from './raidTimelines.ts';

const ME = '76561190000000001', MATE = '76561190000000002';
const died = (tMs: number, steamId = ME, name: string | null = 'Runner21'): ActivityEvent => ({ tMs, seq: tMs, kind: 'died', steamId, name, clanId: null });
/** Explosions at some steps of 10 s, and none at the others. */
const timeline = (steps: Record<number, number>, length = 100): { stepMs: number; raidTimeline: number[] } =>
  ({ stepMs: 10_000, raidTimeline: Array.from({ length }, (_, step) => steps[step] ?? 0) });
const times = (steps: Record<number, number>): number[] => explosionMoments(timeline(steps)).map(moment => moment.tMs / 10_000);

test('the three largest raids have 11, 13, and 7 moments', () => {
  for (const { moments, steps } of RAIDS) assert.equal(explosionMoments({ stepMs: 10_000, raidTimeline: steps }).length, moments);
});

test('a moment has at least 5 explosions and a quarter of the largest step', () => {
  assert.deepEqual(times({ 10: 4 }), []);
  assert.deepEqual(times({ 10: 5 }), [10]);
  assert.deepEqual(times({ 10: 80, 30: 19, 50: 20 }), [10, 50]);
  assert.deepEqual(times({}), []);
  assert.deepEqual(explosionMoments({ stepMs: 10_000, raidTimeline: [] }), []);
});

test('no larger step is within 60 s, and of equal steps the first one counts', () => {
  assert.deepEqual(times({ 10: 20, 16: 30 }), [16]);
  assert.deepEqual(times({ 10: 20, 17: 30 }), [10, 17]);
  assert.deepEqual(times({ 10: 30, 16: 20 }), [10]);
  assert.deepEqual(times({ 10: 30, 16: 30 }), [10]);
  assert.deepEqual(times({ 0: 30, 99: 30 }), [0, 99], 'at the start and at the end of the demo');
  // Steps of another length.
  assert.deepEqual(explosionMoments({ stepMs: 30_000, raidTimeline: [9, 0, 10, 0, 0, 9] }).map(moment => moment.tMs), [60_000, 150_000]);
});

const state = (activity: ActivityEvent[], steps: Record<number, number> = {}): Parameters<typeof momentsOf>[0] =>
  ({ ...initialUiState(), recorderId: ME, activity, overview: timeline(steps) });

test('a jump lands 5 s before a death or before explosions, and says why', () => {
  const moments = momentsOf(state([died(754_000), died(500_000, MATE, 'Ann')], { 10: 64 }));
  assert.deepEqual(moments, [
    { tMs: 100_000, landMs: 95_000, message: '64 explosions at 1:40.' },
    { tMs: 754_000, landMs: 749_000, message: 'Runner21 died at 12:34. Starting 5 s before.' },
  ]);
  assert.deepEqual(momentsOf({ ...state([died(754_000), died(500_000, MATE, 'Ann')]), targetSteamId: MATE }).map(moment => moment.message), ['Ann died at 8:20. Starting 5 s before.'], 'the watched player');
  assert.equal(momentsOf(state([died(3000)]))[0]?.landMs, 0);
});

test('moments within 8 s count as one, and a death comes before explosions', () => {
  const seconds = (...all: Parameters<typeof state>): number[] => momentsOf(state(...all)).map(moment => moment.tMs / 1000);
  assert.deepEqual(seconds([died(100_000), died(108_000), died(108_001)]), [100, 108.001]);
  assert.deepEqual(seconds([died(108_000)], { 10: 64 }), [108]);
  assert.deepEqual(seconds([died(109_000)], { 10: 64 }), [100, 109]);
});

test('N goes on from the moment where the last jump landed, and B goes back', () => {
  const moments = momentsOf(state([died(100_000), died(108_500), died(300_000)]));
  const from = (nowMs: number, step: 1 | -1): number | null => momentFrom(moments, nowMs, step)?.landMs ?? null;
  assert.equal(from(0, 1), 95_000);
  assert.equal(from(95_000, 1), 103_500);
  assert.equal(from(103_500, 1), 295_000);
  assert.equal(from(295_000, 1), null);
  assert.equal(from(295_000, -1), 103_500);
  assert.equal(from(103_500, -1), 95_000);
  assert.equal(from(95_000, -1), null);
  assert.equal(from(300_000, -1), 103_500, 'it has just begun');
  assert.equal(from(300_001, -1), 295_000, 'it is over, so it starts again');
  // A mark is hit exactly, also right before a death.
  const marked = [{ tMs: 100_000, landMs: 100_000, message: '' }, { tMs: 108_500, landMs: 103_500, message: '' }];
  assert.equal(momentFrom(marked, 103_500, -1)?.landMs, 100_000);
});

test('the keys jump, and without a moment they say so', () => {
  const ui = new ReplayUI(), jumps: JumpTarget[] = [];
  ui.jump = target => { jumps.push(target); };
  const said = (): string | undefined => { const text = slot.get().message?.text; clearMessage(); return text; };
  clearMessage();
  update(s => { Object.assign(s, state([died(754_000)]), { currentMs: 10_000 }); });
  runCommand(ui, 'previous-moment');
  assert.deepEqual([jumps, said()], [[], 'No earlier moment.']);
  runCommand(ui, 'next-moment');
  assert.deepEqual(jumps, [{ tMs: 749_000, message: 'Runner21 died at 12:34. Starting 5 s before.' }]);
  // The picture of the jump is not there yet.
  update(s => { s.targetMs = 749_000; });
  runCommand(ui, 'next-moment');
  assert.deepEqual([jumps.length, said()], [1, 'No later moment.']);
});

test('an own mark is hit exactly, and nothing near it is a moment of its own', () => {
  marks.set({ demo: 'demo', list: [{ tMs: 105_000, name: '', mode: 'free', steamId: null, pose: { position: [0, 0, 0], direction: [0, 0, 1] } }], removed: null });
  assert.deepEqual(momentsOf(state([died(108_000), died(300_000)], { 10: 64 })), [
    { tMs: 105_000, landMs: 105_000, message: 'Mark at 1:45.' },
    { tMs: 300_000, landMs: 295_000, message: 'Runner21 died at 5:00. Starting 5 s before.' },
  ]);
  marks.set({ demo: null, list: [], removed: null });
});
