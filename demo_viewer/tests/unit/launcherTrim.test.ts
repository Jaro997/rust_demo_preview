import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

// The launcher page has no build step, so its script is read and run as it is.
type Part = { start: number; end: number };
type TrimLogic = {
  parse(text: string): number | null;
  format(ms: number): string;
  endText(ms: number, duration: number): string;
  typed(start: string, end: string, duration: number): Partial<Part> & { error?: string };
  moveEdge(part: Part, edge: 'start' | 'end', value: number, duration: number): Part;
  movePart(part: Part, start: number, duration: number): Part;
  snap(ms: number, duration: number): number;
  keyStep(key: string, shift: boolean): number | null;
  ticks(duration: number, width: number): { at: number; major: boolean }[];
};
const script = readFileSync(new URL('../../../crates/launcher/web/trim.js', import.meta.url), 'utf8');
const logic = new Function(`${script}\nreturn TrimLogic;`)() as TrimLogic;

test('typed trim times are clock times, minutes or seconds', () => {
  const cases: [string, number | null][] = [
    ['12:30', 750_000], ['1:02:30', 3_750_000], ['75:00', 4_500_000], ['0:01.5', 1_500],
    ['12', 720_000], ['12.5', 750_000], ['12,5', 750_000], ['3 m', 180_000], ['90s', 90_000], ['  ', null],
  ];
  for (const [text, ms] of cases) assert.equal(logic.parse(text), ms, text);
  for (const text of ['abc', '-1', '1:60', '1:60:00', '1:2:3:4', '12:', ':30']) {
    assert.ok(Number.isNaN(logic.parse(text)), text);
  }
});

test('shown trim times can be typed again', () => {
  for (const ms of [0, 1_500, 750_000, 3_750_000]) assert.equal(logic.parse(logic.format(ms)), ms);
  assert.equal(logic.endText(1_234_567, 1_234_567), '20:34');
  assert.deepEqual(logic.typed('', '20:34', 1_234_567), { start: 0, end: 1_234_567 });
});

test('typed trim fields stay ordered and inside the demo', () => {
  const duration = 600_000;
  assert.deepEqual(logic.typed('2', '5:00', duration), { start: 120_000, end: 300_000 });
  assert.deepEqual(logic.typed('', '', duration), { start: 0, end: duration });
  assert.deepEqual(logic.typed('1', '99', duration), { start: 60_000, end: duration });
  assert.match(logic.typed('10', '', duration).error ?? '', /past the end/);
  assert.match(logic.typed('5', '4', duration).error ?? '', /before/);
  assert.match(logic.typed('x', '', duration).error ?? '', /Write a time/);
});

test('trim handles stop at each other and at the demo ends', () => {
  const duration = 600_000, part = { start: 100_000, end: 200_000 };
  assert.deepEqual(logic.moveEdge(part, 'start', 300_000, duration), { start: 199_000, end: 200_000 });
  assert.deepEqual(logic.moveEdge(part, 'start', -Infinity, duration), { start: 0, end: 200_000 });
  assert.deepEqual(logic.moveEdge(part, 'end', 0, duration), { start: 100_000, end: 101_000 });
  assert.deepEqual(logic.moveEdge(part, 'end', Infinity, duration), { start: 100_000, end: duration });
  assert.deepEqual(logic.movePart(part, 900_000, duration), { start: 500_000, end: duration });
  assert.deepEqual(logic.movePart(part, -5, duration), { start: 0, end: 100_000 });
  assert.deepEqual(logic.movePart(part, 900_000, 600_558), { start: 500_000, end: 600_558 });
  assert.deepEqual(logic.movePart({ start: 500_000, end: 600_558 }, 20_000, 600_558), { start: 20_000, end: 120_000 });
  assert.equal(logic.snap(1_499, duration), 1_000);
  assert.equal(logic.snap(1_234_200, 1_234_567), 1_234_567);
  assert.equal(logic.snap(-500, duration), 0);
  assert.equal(logic.keyStep('ArrowRight', false), 1_000);
  assert.equal(logic.keyStep('ArrowLeft', true), -60_000);
  assert.equal(logic.keyStep('a', false), null);
});

test('the trim scale fits its labels to the length and width', () => {
  for (const duration of [20_000, 300_000, 1_800_000, 2_700_000]) {
    for (const width of [300, 540]) {
      const majors = logic.ticks(duration, width).filter((tick) => tick.major);
      assert.ok(majors.length >= 3, `${duration} at ${width}`);
      for (let i = 1; i < majors.length; i++) {
        assert.ok(((majors[i].at - majors[i - 1].at) / duration) * width >= 52);
      }
    }
  }
});
