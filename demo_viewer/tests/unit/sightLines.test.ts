import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { SightLines, type Lookers } from '../../src/scene/sightLines.ts';
import { FARTHEST, SightRays, type Cast } from '../../src/scene/solids/sightRays.ts';

const EYE = new THREE.Vector3(0, 1.5, 0), AHEAD = new THREE.Vector3(0, 0, 1);
/** A wall across the z axis. */
const wallAt = (z: number): Cast => (from, way, hit) => {
  const distance = (z - from.z) / way.z;
  if (distance > 0 && distance < hit.distance) Object.assign(hit, { distance, x: 0, y: 0, z: -1 });
};
const turned = (degrees: number): THREE.Vector3 => new THREE.Vector3(Math.sin(THREE.MathUtils.degToRad(degrees)), 0, Math.cos(THREE.MathUtils.degToRad(degrees)));
/** A clock that moves only by hand, and by `cost` ms for each ray. */
function clock(cast: Cast, cost = 0): { rays: SightRays; time: { now: number }; count: () => number } {
  const time = { now: 0 };
  let count = 0;
  const rays = new SightRays((from, way, hit) => { count++; time.now += cost; cast(from, way, hit); }, () => time.now);
  return { rays, time, count: () => count };
}

test('a line ends at the wall, and without one after 300 m', () => {
  const { rays } = clock(wallAt(20)), ahead = rays.aim('a', EYE, AHEAD), back = rays.aim('b', EYE, turned(180));
  assert.equal(ahead.length, 0, 'nobody knows yet');
  rays.test();
  assert.deepEqual([ahead.length, ahead.ends], [20, true]);
  assert.deepEqual([back.length, back.ends], [FARTHEST, false]);
});

test('until its next ray the line stays on the plane of the wall', () => {
  // Every ray takes the whole time of a picture, so only one of the three gets it.
  const { rays, time } = clock(wallAt(20), 5);
  const aim = (degrees: number): number[] => ['a', 'b', 'c'].map(key => rays.aim(key, EYE, turned(degrees)).length);
  for (let i = 0; i < 4; i++) { aim(0); rays.test(); }
  time.now += 10;
  for (const degrees of [5, 10, 15, 20]) {
    const exact = 20 / Math.cos(THREE.MathUtils.degToRad(degrees));
    for (const length of aim(degrees)) assert.ok(Math.abs(length - exact) < 1e-9, `${length} is not ${exact}`);
    rays.test();
  }
});

test('a plane that is nearly along the look does not send the line far away', () => {
  const { rays } = clock(wallAt(20), 5);
  rays.aim('a', EYE, AHEAD);
  rays.test();
  assert.equal(rays.aim('a', EYE, turned(89)).length, 20);
});

test('who stands still needs a new ray only now and then', () => {
  const { rays, time, count } = clock(wallAt(20));
  for (let i = 0; i < 60; i++) { rays.aim('a', EYE, AHEAD); rays.test(); time.now += 10; }
  assert.equal(count(), 1);
  for (let i = 0; i < 60; i++) { rays.aim('a', EYE, AHEAD); rays.test(); time.now += 10; }
  assert.equal(count(), 2, 'a door can have opened');
  for (let i = 1; i <= 10; i++) { rays.aim('a', EYE, turned(i)); rays.test(); time.now += 10; }
  assert.equal(count(), 12);
});

test('the time of a picture is limited, and everybody has a turn', () => {
  const { rays, count } = clock(wallAt(20), 0.05), keys = Array.from({ length: 100 }, (_, i) => String(i));
  const round = (degrees: number): number[] => { const all = keys.map(key => rays.aim(key, EYE, turned(degrees))); rays.test(); return all.map(ray => ray.length); };
  round(0);
  assert.ok(count() <= 22, `${count()} rays in the first picture`);
  for (let i = 1; i < 6; i++) round(i);
  assert.ok(round(6).every(length => length > 0), 'after some pictures everybody has a line');
  const before = count();
  round(7);
  assert.ok(count() - before <= 5, `${count() - before} rays`);
});

test('who is gone or has jumped starts anew', () => {
  const { rays } = clock(wallAt(20));
  rays.aim('a', EYE, AHEAD); rays.test();
  assert.equal(rays.aim('a', new THREE.Vector3(0, 1.5, 10), AHEAD).length, 0, 'a teleport');
  rays.test();
  assert.equal(rays.aim('a', new THREE.Vector3(0, 1.5, 10), AHEAD).length, 10);
  rays.test(); rays.test();
  assert.equal(rays.aim('a', new THREE.Vector3(0, 1.5, 10), AHEAD).length, 0);
});

/** Players along the x axis who all look ahead. */
function lookers(count: number, clanId: string | null = null): Lookers & { selected?: string; hidden?: string } {
  const world: Lookers & { selected?: string; hidden?: string } = {
    playerKeys: Array.from({ length: count }, (_, i) => String(i)),
    lookOf: (key, eye, way) => { eye.set(Number(key), 1.5, 0); way.copy(AHEAD); return key !== world.hidden; },
    getVisual: key => ({ clanId, selected: key === world.selected }),
  };
  return world;
}

test('each player has a line in the colour of the clan, the watched and the selected one in cream', () => {
  const lines = new SightLines(wallAt(20)), world = lookers(4);
  const mesh = lines.root.children[1] as THREE.Mesh<THREE.InstancedBufferGeometry>;
  assert.equal(lines.root.visible, false);
  assert.equal(lines.update(world, '1'), true);
  world.selected = '2';
  assert.equal(lines.update(world, '1'), true);
  const { geometry } = mesh, look = geometry.getAttribute('look');
  assert.equal(geometry.instanceCount, 4);
  const colors = [0, 1, 2, 3].map(i => new THREE.Color(look.getX(i), look.getY(i), look.getZ(i)).getHexString());
  assert.equal(colors[1], 'efece3');
  assert.equal(colors[2], 'efece3');
  assert.equal(colors[0], colors[3]);
  assert.notEqual(colors[0], 'efece3');
  assert.deepEqual([0, 1, 2].map(axis => geometry.getAttribute('end').getComponent(3, axis)), [3, 1.5, 20]);
  assert.equal(look.getW(0), 1, 'a mark on the wall');
  assert.equal(lines.update(world, '1'), false, 'the same picture');
  world.hidden = '0';
  assert.equal(lines.update(world, '1'), true);
  assert.equal(geometry.instanceCount, 3);
  assert.equal(lines.update(null, null), true);
  assert.equal(lines.root.visible, false);
  assert.equal(lines.update(null, null), false);
  lines.dispose();
});

test('the line begins at the head that runs before the eyes of the recording', () => {
  const heads: Record<string, number> = { 0: 0.4, 1: -0.2, 2: 30 };
  const lines = new SightLines(wallAt(20), (key, out) => { out.set(Number(key), 1.7, heads[key]); return key !== '3'; });
  lines.update(lookers(4), null);
  const start = (lines.root.children[1] as THREE.Mesh).geometry.getAttribute('start');
  assert.deepEqual([0, 1, 2, 3].map(i => +start.getZ(i).toFixed(3)), [0.4, 0, 0.6, 0]);
  assert.deepEqual([start.getX(0), start.getY(0)], [0, 1.5], 'on the same straight line');
  lines.dispose();
});

test('there is room for more players than before', () => {
  const lines = new SightLines(wallAt(20));
  lines.update(lookers(3), null);
  for (let i = 0; i < 5; i++) lines.update(lookers(200), null);
  assert.equal((lines.root.children[0] as THREE.Mesh<THREE.InstancedBufferGeometry>).geometry.instanceCount, 200);
  lines.dispose();
});

test('behind walls the lines follow the rule of the names', () => {
  const lines = new SightLines(wallAt(20)), [behind, front] = lines.root.children;
  lines.throughWalls = false;
  assert.deepEqual([behind.visible, front.visible], [false, true]);
  lines.throughWalls = true;
  assert.equal(behind.visible, true);
  lines.dispose();
});
