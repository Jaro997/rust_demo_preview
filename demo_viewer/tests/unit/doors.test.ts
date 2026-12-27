import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { Doors, OPEN, partsAt, type DoorModels, type DoorMotion } from '../../src/scene/doors.ts';

const slid = (x: number): number[] => [1, 0, 0, x, 0, 1, 0, 0, 0, 0, 1, 0];
const MOTION: DoorMotion = {
  bones: { 7: { at: slid(0.5), part: 0 }, 8: { at: slid(9) } },
  parts: 1, frame: true,
  open: { seconds: 2, frames: [[slid(0)], [slid(1)], [slid(2)]] },
  close: { seconds: 1, frames: [[slid(2)], [slid(0)]] },
};
const DOOR = 'door.glb', PATH = 'assets/door';
const x = (matrix: THREE.Matrix4 | null | undefined): number | undefined => matrix?.elements[12];
const later = (): Promise<void> => new Promise(resolve => { setTimeout(resolve, 0); });

function setup(models: Partial<DoorModels> = {}) {
  const stirred: string[] = [];
  const doors = new Doors({ keep: () => Promise.resolve(), motion: () => Promise.resolve(MOTION), localName: model => model === DOOR ? PATH : undefined, ...models }, entity => { stirred.push(entity); }, () => {});
  doors.advance(0, true);
  return { doors, stirred };
}

test('a door goes the way of its movement and ends at the last frame', () => {
  assert.equal(x(partsAt(MOTION, true, 0)?.[0]), 0);
  assert.equal(x(partsAt(MOTION, true, 0.5)?.[0]), 0.5);
  assert.equal(x(partsAt(MOTION, true, 99)?.[0]), 2);
  assert.equal(x(partsAt(MOTION, false, 0.5)?.[0]), 1);
  assert.equal(partsAt(MOTION, false, 1), null);
});

test('a door that is open from the start shows its open model and does not swing', async () => {
  const { doors } = setup();
  doors.look('a', DOOR, OPEN);
  await later();
  assert.deepEqual(doors.look('a', DOOR, OPEN), { model: `game:${PATH}~open`, parts: [] });
  assert.equal(doors.moving, false);
});

test('a door that opens swings, carries its lock, and then rests', async () => {
  const { doors, stirred } = setup();
  doors.look('a', DOOR, 0);
  await later();
  assert.equal(doors.look('a', DOOR, 0).model, DOOR);
  await later();
  doors.advance(1000);
  doors.look('a', DOOR, OPEN);
  assert.equal(doors.moving, true);
  doors.advance(2000);
  assert.ok(stirred.includes('a'));
  const look = doors.look('a', DOOR, OPEN);
  assert.equal(look.model, null);
  assert.deepEqual(look.parts.map(part => [part.name, x(part.matrix)]), [['part0', 1], ['static', undefined]]);
  assert.equal(x(doors.socket('lock', 'a', DOOR, true, OPEN, 7)), 1.5);
  assert.equal(x(doors.socket('lock', 'a', DOOR, true, OPEN, 8)), 9);
  doors.advance(3000);
  assert.equal(doors.look('a', DOOR, OPEN).model, `game:${PATH}~open`);
  assert.equal(doors.moving, false);
  assert.equal(x(doors.socket('lock', 'a', DOOR, true, OPEN, 7)), 2.5);
});

test('a jump in the replay shows the state at once', async () => {
  const { doors } = setup();
  doors.look('a', DOOR, 0);
  await later();
  doors.look('a', DOOR, 0);
  doors.advance(5000, true);
  assert.equal(doors.look('a', DOOR, OPEN).model, `game:${PATH}~open`);
  assert.equal(doors.moving, false);
});

test('a door never vanishes while a model loads, or when the game has none', async () => {
  const waits = setup({ keep: () => new Promise(() => {}) }).doors;
  waits.look('a', DOOR, 0);
  await later();
  waits.look('a', DOOR, 0);
  waits.advance(10);
  assert.equal(waits.look('a', DOOR, OPEN).model, DOOR);
  const none = setup({ motion: () => Promise.reject(new Error('404')) }).doors;
  none.look('a', DOOR, OPEN);
  await later();
  assert.equal(none.look('a', DOOR, OPEN).model, DOOR);
  assert.equal(none.look('b', 'other.glb', OPEN).model, 'other.glb');
  assert.equal(none.socket('lock', 'b', 'other.glb', true, 0, 7), undefined);
});
