import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DISPLAY_FPS, NO_FPS_LIMIT } from '../../src/graphics.ts';
import { FramePace, frameLimit } from '../../src/state/framePace.ts';
import { DynamicResolution } from '../../src/scene/world/dynamicResolution.ts';

/** Frames that a limit lets through in one second, when the page asks at this rate. */
function shown(rate: number, limit: number): number {
  const pace = new FramePace();
  let count = 0;
  for (let i = 0; i < rate * 4; i++) if (pace.take(i * 1000 / rate, limit)) count++;
  return count / 4;
}

test('the mean frame rate is the limit, whatever the page asks for', () => {
  for (const rate of [1000, 777, 240]) for (const limit of [30, 60, 144]) assert.ok(Math.abs(shown(rate, limit) - limit) <= 1, `${rate} ${limit}: ${shown(rate, limit)}`);
  assert.equal(shown(240, 0), 240);
  assert.equal(shown(60, 144), 60, 'a slow page shows all it has');
  assert.equal(shown(240, 240), 240);
});

test('a long pause does not make up for lost frames', () => {
  const pace = new FramePace();
  assert.ok(pace.take(0, 100));
  assert.ok(pace.take(500, 100));
  assert.ok(!pace.take(505, 100));
  assert.ok(pace.take(510, 100));
});

test('the page sleeps until shortly before the next frame', () => {
  const pace = new FramePace();
  assert.equal(pace.sleep(0), 0);
  pace.take(0, 100);
  assert.equal(pace.sleep(1), 8);
  assert.equal(pace.sleep(8.5), 0);
});

test('a PC with late timers still reaches the limit', () => {
  const pace = new FramePace();
  let now = 0, count = 0;
  while (now < 4000) {
    if (pace.take(now, 144)) count++;
    const wait = pace.sleep(now);
    // The first frame after a timer takes 12 ms here, and one after another frame 1 ms.
    now += wait > 0 ? wait + 12 : 1;
  }
  assert.ok(count / 4 > 140, `${count / 4} frames per second`);
});

test('the limit follows the monitor, the other window, and a standing picture', () => {
  const usual = { maxFps: DISPLAY_FPS, backgroundFps: '60' } as const, free = { maxFps: NO_FPS_LIMIT, backgroundFps: 'same' } as const;
  assert.equal(frameLimit(usual, 240, true, true), 240);
  assert.equal(frameLimit(usual, 0, true, true), 0, 'a browser waits for the monitor itself');
  assert.equal(frameLimit(usual, 240, false, true), 60);
  assert.equal(frameLimit({ ...usual, maxFps: 30 }, 240, false, true), 30);
  assert.equal(frameLimit(free, 240, false, true), 0);
  assert.equal(frameLimit(free, 240, true, false), 240, 'nothing moves');
});

/** Shares of the picture over some seconds, for a card that needs `full` ms for all pixels. */
function shares(full: (second: number) => number, seconds: number, budget = 10): number[] {
  const dynamic = new DynamicResolution(), seen: number[] = [dynamic.share];
  for (let now = 0; now < seconds * 1000; now += 20) if (dynamic.add(full(now / 1000) * dynamic.share ** 2, budget, now)) seen.push(dynamic.share);
  return seen;
}

test('the resolution goes down only as far as the frame rate needs', () => {
  assert.deepEqual(shares(() => 8, 60), [1]);
  assert.deepEqual(shares(() => 13, 60), [1, 0.8]);
  assert.equal(shares(() => 100, 60).at(-1), 0.5);
});

test('the resolution comes back after calm, and does not swing', () => {
  const back = shares(second => second < 10 ? 16 : 5, 40);
  assert.equal(back.at(-1), 1);
  // Half of the work does not depend on the pixels, so a guess can be wrong.
  const dynamic = new DynamicResolution();
  let changes = 0;
  for (let now = 0; now < 120_000; now += 20) if (dynamic.add(5 + 6 * dynamic.share, 10, now)) changes++;
  assert.ok(changes <= 6, `${changes} changes`);
});
