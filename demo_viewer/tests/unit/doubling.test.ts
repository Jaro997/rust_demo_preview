import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DISPLAY_FPS } from '../../src/graphics.ts';
import { Doubling, TwoParts } from '../../src/state/doubling.ts';
import { doubledLimit, FramePace } from '../../src/state/framePace.ts';
import { fpsText } from '../../src/utils.ts';

/** Some seconds of drawn pictures at a steady rate. */
function play(rule: Doubling, rate: number, seconds: number, most = 240, work = 1000 / rate): boolean {
  for (let i = 0; i < rate * seconds; i++) rule.add(1000 / rate, most, work);
  return rule.on;
}

test('made pictures come on every PC that is slower than the monitor', () => {
  for (const [rate, on] of [[8, true], [25, true], [45, true], [120, true], [170, true], [200, false], [400, false]] as const) assert.equal(play(new Doubling(), rate, 2), on, `${rate}`);
  assert.equal(play(new Doubling(), 60, 2, 60), false, 'a monitor with 60 Hz');
  assert.equal(play(new Doubling(), 30, 2, 60), true, 'a slow PC with it');
});

test('they stay on when the PC gets slower', () => {
  const rule = new Doubling();
  for (const rate of [120, 45, 20, 8, 90]) assert.ok(play(rule, rate, 2), `${rate}`);
});

test('it stops when the PC is fast enough, and asks less often when that was wrong', () => {
  const rule = new Doubling();
  const changes: number[] = [];
  let was = false;
  // The work looks short, but alone the PC only reaches 140.
  for (let ms = 0; ms < 120_000; ms += 7) {
    rule.add(7, 240, 3);
    if (rule.on !== was) { was = rule.on; if (!was) changes.push(ms); }
  }
  assert.ok(changes.length >= 3 && changes.length <= 6, `${changes.length}`);
  assert.ok(changes[2] - changes[1] > changes[1] - changes[0]);
});

test('it stays on while made pictures do not reach the wanted rate, or while the limit of the settings is lower', () => {
  // The graphics card is slow, and the processor waits for it.
  const slow = new Doubling();
  for (let i = 0; i < 30 * 60; i++) { slow.add(1000 / 30, 144, 3); if (i > 30) assert.ok(slow.on, `${i}`); }
  // Max FPS 60 on a monitor with 144 Hz: alone there are never more than 60.
  const limited = new Doubling();
  for (let i = 0; i < 60 * 60; i++) { limited.add(1000 / 60, 120, 3, 60); if (i > 60) assert.ok(limited.on, `${i}`); }
});

test('a window in the background changes nothing', () => {
  const rule = new Doubling();
  assert.ok(play(rule, 100, 1));
  for (let i = 0; i < 1000; i++) rule.add(10, 0, 10);
  assert.ok(rule.on);
});

test('one long part does not slow the pictures after it', () => {
  let time = 0;
  const parts = new TwoParts({ begin: () => [][Symbol.iterator](), done: () => {}, finish: 'finish', last: 'last', news: () => 0, clock: () => time += cost });
  let cost = 2;
  const pair = (): void => { parts.first(time); parts.second(time, time); };
  for (let i = 0; i < 6; i++) pair();
  const usual = parts.limit(1000);
  cost = 150;
  parts.first(time);
  cost = 2;
  pair();
  assert.equal(parts.limit(1000), usual);
});

test('a pause says nothing about the speed', () => {
  const rule = new Doubling();
  assert.ok(play(rule, 100, 1));
  for (let i = 0; i < 20; i++) rule.add(5000, 240, 10);
  assert.ok(rule.on);
});

test('the limit of the settings counts drawn pictures, and the monitor shown ones', () => {
  const same = { maxFps: DISPLAY_FPS, backgroundFps: 'same' } as const;
  assert.equal(doubledLimit(same, 240, false), 240);
  assert.equal(doubledLimit({ ...same, maxFps: 60 }, 240, true), 120);
  assert.equal(doubledLimit({ ...same, maxFps: 165 }, 240, true), 240);
  assert.equal(doubledLimit({ ...same, backgroundFps: '60' }, 240, false), 0, 'nobody looks');
  assert.equal(doubledLimit(same, 0, true), 0, 'nobody knows the monitor');
});

test('doubled pictures wait for their time, and a late one does not hurry the next', () => {
  let time = 0;
  const pace = new FramePace(), clock = (): number => time += 0.1, shown: number[] = [];
  for (const work of [3, 3, 3, 9, 3, 3]) { shown.push(pace.hold(clock, 200)); time += work; }
  const gaps = shown.slice(1).map((ms, i) => ms - shown[i]);
  [5, 5, 5, 9, 5].forEach((ms, i) => assert.ok(Math.abs(gaps[i] - ms) < 0.4, `${gaps}`));
});

test('doubled pictures keep a low limit too, and a very early one waits only a little', () => {
  let time = 0;
  const pace = new FramePace(), clock = (): number => time += 0.1, shown: number[] = [];
  for (let i = 0; i < 8; i++) { shown.push(pace.hold(clock, 60)); time += 3; }
  shown.slice(1).forEach((ms, i) => assert.ok(Math.abs(ms - shown[i] - 16.7) < 0.4, `${ms - shown[i]}`));
  const from = time;
  pace.hold(clock, 10);
  const next = pace.hold(clock, 10);
  assert.ok(next - from < 40, `${next - from}`);
});

/** A PC where each piece takes its time. `log` holds what ran in each part. */
function desk(costs: Record<string, number>, change = { count: 0 }) {
  let time = 0;
  const log: string[][] = [], done: number[] = [];
  const parts = new TwoParts({
    *begin(now) { for (const [name, ms] of Object.entries(costs)) { if (name !== 'begin') yield name; time += ms; log.at(-1)!.push(`${name} ${now}`); } },
    done: now => done.push(now), finish: 'finish', last: 'render', news: () => change.count, clock: () => time,
  });
  const run = (pictures: number): void => {
    for (let i = 0; i < pictures; i++) {
      log.push([]); parts.first(time);
      log.push([]); parts.second(i + 1, time);
    }
  };
  return { parts, run, log, done };
}
const COSTS = { begin: 1, figures: 1, cull: 1, shadow: 1, effects: 1, render: 1, finish: 1, sight: 1 };

test('both parts take the same time, and each picture is whole', () => {
  const { run, log, done, parts } = desk(COSTS);
  run(100);
  const [first, second] = log.slice(-2);
  assert.equal(first.length, 4);
  assert.equal(second.length, 4);
  assert.deepEqual([...first, ...second].map(text => text.split(' ')[0]), ['cull', 'shadow', 'effects', 'render'].concat(['finish', 'sight', 'begin', 'figures']));
  assert.deepEqual(done, Array.from({ length: 100 }, (_, i) => i));
  assert.ok(Math.abs(parts.both - 8) < 0.1);
  assert.ok(parts.limit(240) < 250 && parts.limit(1000) > 200);
});

test('the first picture is made at once, and the next one is for a later moment', () => {
  const { parts, log, done } = desk(COSTS);
  log.push([]); parts.whole(100);
  assert.deepEqual(log[0], Object.keys(COSTS).map(name => `${name} 100`));
  log.push([]); parts.first(108);
  assert.deepEqual(log[1], ['begin', 'figures', 'cull', 'shadow', 'effects', 'render'].map(name => `${name} 108`));
  log.push([]); parts.second(116, 116);
  assert.deepEqual(log[2].slice(0, 3), ['finish 108', 'sight 108', 'begin 116']);
  assert.deepEqual(done, [100, 108]);
});

test('a long end leaves the whole beginning to the first part, and render never comes early', () => {
  const late = desk({ ...COSTS, finish: 20 });
  late.run(50);
  assert.deepEqual(late.log.at(-1)!.map(text => text.split(' ')[0]), ['finish', 'sight']);
  const early = desk({ ...COSTS, render: 30 });
  early.run(50);
  assert.ok(!early.log.at(-1)!.some(text => text.startsWith('render')));
});

test('a change from outside begins the picture again', () => {
  const change = { count: 0 }, { parts, log, done } = desk(COSTS, change);
  log.push([]); parts.first(0);
  change.count++;
  log.push([]); parts.second(1, 0);
  assert.deepEqual(log[1].slice(0, 8), Object.keys(COSTS).map(name => `${name} 0`));
  assert.deepEqual(done, [0]);
});

test('a picture that has not changed is over after the first part', () => {
  const { parts, log, done } = desk({ begin: 1, figures: 1 });
  log.push([]); parts.first(0);
  assert.deepEqual(done, [0]);
  log.push([]); parts.second(1, 0);
  assert.deepEqual(done, [0]);
});

test('the counter names drawn pictures, and shown ones only when there are more', () => {
  assert.equal(fpsText({ fps: 119.7, shownFps: 239.6 }), '120 FPS (240 shown)');
  assert.equal(fpsText({ fps: 144.2, shownFps: 144.2 }), '144 FPS');
});
