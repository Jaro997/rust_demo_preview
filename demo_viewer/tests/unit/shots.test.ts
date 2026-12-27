import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SignalEvent } from '../../src/replay/types.ts';
import { Shots } from '../../src/scene/shots.ts';

const signal = (tMs: number, player: string | null, entity = 'rifle', number = 0): SignalEvent =>
  ({ kind: 'signal.event', seq: tMs, tMs, entity, signal: number, text: null, player }) as SignalEvent;
const shots = (): Shots => new Shots(entity => entity === 'rifle');

test('somebody shoots for 600 ms after the last shot of a gun', () => {
  const all = shots();
  all.add([signal(1000, 'A'), signal(1300, 'A')]);
  assert.equal(all.update(990), false, 'the picture has not reached the shot');
  assert.equal(all.update(1000), true);
  assert.deepEqual([...all.shooting], ['A']);
  assert.equal(all.update(1500), false, 'a burst changes nothing in its middle');
  assert.equal(all.update(1899), false);
  assert.equal(all.update(1900), true);
  assert.equal(all.shooting.size, 0);
});

test('tools, other signals, and guns without a player do not shoot', () => {
  const all = shots();
  all.add([signal(1000, 'A', 'hatchet'), signal(1000, 'A', 'rifle', 3), signal(1000, null)]);
  assert.equal(all.update(1000), false);
  assert.equal(all.shooting.size, 0);
});

test('the set stays the same one until somebody begins or ends', () => {
  const all = shots();
  all.add([signal(1000, 'A')]);
  all.update(1000);
  const before = all.shooting;
  all.add([signal(1100, 'A')]);
  all.update(1100);
  assert.equal(all.shooting, before);
  all.add([signal(1200, 'B')]);
  all.update(1200);
  assert.deepEqual([...all.shooting], ['A', 'B']);
  assert.deepEqual([...before], ['A']);
});

test('after a jump in time only the shots of the new time count', () => {
  const all = shots();
  all.add([signal(5000, 'A')]);
  all.update(5000);
  all.add([signal(1000, 'B')], true);
  assert.equal(all.update(1100), true);
  assert.deepEqual([...all.shooting], ['B']);
});
