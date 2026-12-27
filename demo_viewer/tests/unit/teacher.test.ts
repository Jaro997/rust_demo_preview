import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { forgetShown } from '../../src/state/shown.ts';
import { FLOWN_MS, Teacher, type Situation } from '../../src/state/teacher.ts';

const REST: Situation = { level: 'change', mode: 'eyes', look: false, looking: false, playing: true, gone: false, aim: null, players: false, flownMs: 0 };

/** A teacher with a clock and a situation that changes in parts. */
function lessonsOf(start: Partial<Situation> = {}): (now: number, change?: Partial<Situation>) => string | null {
  const teacher = new Teacher();
  let s = { ...REST, ...start };
  return (now, change = {}) => {
    s = { ...s, ...change };
    const { step, line } = teacher.next(now, s);
    return step ? `step ${step}` : line;
  };
}

/** Skip the first steps on this PC. */
function knowsSteps(): void {
  lessonsOf({ level: 'off' })(0, { look: true, flownMs: FLOWN_MS, players: true });
}

beforeEach(forgetShown);

test('one first step after the other, each until it is done', () => {
  const at = lessonsOf();
  assert.equal(at(0), 'step look');
  assert.equal(at(3000, { look: true, looking: true }), 'step fly');
  assert.equal(at(5000, { mode: 'free', looking: false, flownMs: 600 }), 'step fly');
  assert.equal(at(5500, { flownMs: FLOWN_MS }), 'step pointer');
  assert.equal(at(7000, { mode: 'eyes', look: false }), 'eyes', 'a free pointer is there already');
  assert.equal(at(7500, { look: true, looking: true }), 'step pointer');
  assert.notEqual(at(8000, { players: true }), 'step pointer');
  // Done steps do not come back in the next demo.
  const next = lessonsOf();
  assert.equal(next(0), 'eyes');
});

test('a step goes after 10 s, comes once more in the next demo, and then never again', () => {
  for (const demo of [1, 2]) {
    const at = lessonsOf();
    assert.equal(at(0), 'step look', `demo ${demo}`);
    assert.equal(at(9999), 'step look');
    assert.equal(at(10_000), 'step fly');
    assert.equal(at(20_000), null, 'the pointer is free, so nothing needs to bring it back');
  }
  assert.equal(lessonsOf()(0), 'eyes');
});

test('the user can start all steps again in the same demo', () => {
  const at = lessonsOf();
  at(0);
  assert.equal(at(1000, { look: true, flownMs: FLOWN_MS, players: true }), 'eyes');
  forgetShown();
  assert.equal(at(20_000, { look: false, flownMs: 0, players: false }), 'step look');
});

test('the line of an absent player comes before a step', () => {
  const at = lessonsOf();
  assert.equal(at(0), 'step look');
  assert.equal(at(1000, { gone: true }), 'step look');
  assert.equal(at(3000), 'gone');
  assert.equal(at(11_000), 'step fly', 'the time of the first step is over');
});

test('a line shows for 8 s after the camera or the hand changed, five times on this PC', () => {
  knowsSteps();
  const at = lessonsOf();
  assert.equal(at(0), 'eyes');
  assert.equal(at(7999), 'eyes');
  assert.equal(at(8000), null);
  assert.equal(at(9000, { mode: 'free', look: true }), 'free');
  let now = 10_000;
  for (let time = 2; time <= 5; time++) {
    assert.equal(at(now += 100, { look: false }), 'cursor');
    assert.equal(at(now += 100, { look: true }), 'free');
  }
  at(now + 100, { look: false });
  assert.equal(at(now + 200, { look: true }), null, 'the sixth time');
  assert.equal(at(now + 300, { level: 'always' }), 'free');
  assert.equal(at(now + 60_000), 'free');
  assert.equal(at(now + 60_100, { level: 'off' }), null);
});

test('a pause has its own line, and playing on brings back that of the camera', () => {
  knowsSteps();
  const at = lessonsOf();
  assert.equal(at(0), 'eyes');
  assert.equal(at(1000, { playing: false }), 'pause');
  assert.equal(at(2000, { playing: true }), 'eyes');
  assert.equal(at(8500), null);
  assert.equal(at(9000, { playing: false }), 'pause');
  assert.equal(at(10_000, { mode: 'follow', look: true }), 'follow');
});

test('the line for an absent player comes after 2 s and has no limit', () => {
  knowsSteps();
  for (let time = 0; time < 8; time++) {
    const at = lessonsOf();
    at(0);
    assert.notEqual(at(20_000, { gone: true }), 'gone');
    assert.equal(at(22_000), 'gone');
    assert.equal(at(29_999), 'gone');
    assert.equal(at(30_000), null);
  }
});

test('a highlighted player teaches what a click does', () => {
  knowsSteps();
  const at = lessonsOf();
  at(0);
  assert.equal(at(10_000, { aim: 'pointer' }), null, 'a pointer on its way shows nothing');
  assert.equal(at(10_300), 'aim-pointer');
  assert.equal(at(12_000, { aim: null }), null);
  assert.equal(at(13_000, { aim: 'crosshair', look: true, looking: true }), 'around');
  assert.equal(at(13_300), 'aim-crosshair');
});

test('the teacher names a time in the future for the next question', () => {
  knowsSteps();
  const teacher = new Teacher();
  for (const [now, change] of [[0, {}], [8000, {}], [9000, { gone: true }], [11_000, {}], [19_000, {}], [20_000, { level: 'always' }]] as const) {
    const { at } = teacher.next(now, { ...REST, gone: now >= 9000, ...change });
    assert.ok(at > now, `${now} -> ${at}`);
  }
});
