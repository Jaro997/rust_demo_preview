import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LOOKS, Sight } from '../../src/scene/sight.ts';

const EYE = { x: 0, y: 0, z: 0 };
const HIDDEN = Uint32Array.of(0b1111);

/** Slots that no gap opens. */
const FAR = { matrices: new Float32Array(96 * 16).fill(-1000), radii: new Float32Array(96), usedSlots: 96 };

/** A sight that knows four slots as hidden. */
function hidden(): Sight {
  const sight = new Sight(4);
  sight.watched = true;
  for (let i = 0; i < LOOKS; i++) sight.answer(HIDDEN, sight.ask(), EYE, FAR);
  assert.deepEqual([...sight.hidden], [1, 1, 1, 1]);
  return sight;
}

/** Slots of radius 1 at these places. */
function places(...middles: readonly (readonly [number, number, number])[]) {
  const matrices = new Float32Array(middles.length * 16);
  middles.forEach((middle, slot) => { middle.forEach((value, k) => { matrices[slot * 16 + 3 + k * 4] = value; }); });
  return { matrices, radii: new Float32Array(middles.length).fill(1), usedSlots: middles.length };
}

test('a slot hides after several answers in a row, and one other answer shows it', () => {
  const sight = new Sight(4);
  for (let i = 0; i < LOOKS - 1; i++) sight.answer(HIDDEN, sight.ask(), EYE, FAR);
  assert.deepEqual([...sight.hidden], [0, 0, 0, 0]);
  sight.answer(Uint32Array.of(0b01), sight.ask(), EYE, FAR);
  assert.deepEqual([...sight.hidden], [1, 0, 0, 0]);
  const { version } = sight;
  sight.answer(Uint32Array.of(0b10), sight.ask(), EYE, FAR);
  assert.deepEqual([...sight.hidden], [0, 0, 0, 0]);
  assert.ok(sight.version > version, 'the batches look again');
});

test('new contents show at once, and an older question does not hide them', () => {
  const sight = hidden(), old = sight.ask();
  sight.show(2);
  assert.deepEqual([...sight.hidden], [1, 1, 0, 1]);
  for (let i = 0; i < LOOKS; i++) sight.answer(HIDDEN, old, EYE, FAR);
  assert.equal(sight.hidden[2], 0);
  for (let i = 0; i < LOOKS; i++) sight.answer(HIDDEN, sight.ask(), EYE, FAR);
  assert.equal(sight.hidden[2], 1);
});

test('a wall that goes away shows what is behind it, and nothing else', () => {
  const sight = hidden(), old = sight.ask();
  sight.leave(0, 0, -10, 2);
  // Behind the gap, beside it, in front of it, and behind the eye.
  const middles = places([0, 0, -30], [40, 0, -30], [0, 0, -3], [0, 0, 30]);
  sight.open(EYE, middles);
  assert.deepEqual([...sight.hidden], [0, 1, 1, 1]);
  for (let i = 0; i < LOOKS; i++) sight.answer(HIDDEN, old, EYE, middles);
  assert.equal(sight.hidden[0], 0, 'an older question still saw the wall');
  for (let i = 0; i < LOOKS; i++) sight.answer(HIDDEN, sight.ask(), EYE, middles);
  assert.equal(sight.hidden[0], 1, 'newer ones know that something else covers it');
});

test('a gap next to the eye or very many gaps show everything', () => {
  const middles = places([0, 0, -30], [40, 0, -30], [0, 0, -3], [0, 0, 30]);
  const near = hidden();
  near.leave(0, 0, -1, 2);
  near.open(EYE, middles);
  assert.deepEqual([...near.hidden], [0, 0, 0, 0]);
  const many = hidden();
  for (let i = 0; i < 100; i++) many.leave(500, 0, 0, 1);
  many.open(EYE, middles);
  assert.deepEqual([...many.hidden], [0, 0, 0, 0]);
});

test('what is hidden stays hidden when the pool grows, and a jump shows everything', () => {
  const sight = hidden();
  sight.grow(8);
  assert.deepEqual([...sight.hidden], [1, 1, 1, 1, 0, 0, 0, 0]);
  sight.reveal();
  assert.ok(sight.hidden.every(value => value === 0));
});

test('each bit of an answer belongs to its own slot', () => {
  const sight = new Sight(96), found = Uint32Array.of(1 << 31, 0, 0b101);
  for (let i = 0; i < LOOKS; i++) sight.answer(found, sight.ask(), EYE, FAR);
  assert.deepEqual([...sight.hidden].flatMap((value, slot) => value ? [slot] : []), [31, 64, 66]);
});
