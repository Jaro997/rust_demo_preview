import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { CameraWalls } from '../../src/scene/cameraWalls.ts';
import { SolidGrid } from '../../src/scene/solids/solidGrid.ts';
import { SolidShape } from '../../src/scene/solids/solidShape.ts';

const FOCUS = new THREE.Vector3(0, 1, 0), BACK = new THREE.Vector3(0, 0, 1);

/** Walls of some width and 3 m height across the way of the camera, which is 10 m long. */
function setup(...walls: [x: number, z: number, width?: number][]): { grid: SolidGrid; at: (time: number, focus?: THREE.Vector3) => number; walls: CameraWalls } {
  let now = 0;
  const grid = new SolidGrid(8), finder = new CameraWalls((from, way, hit) => { grid.cast(from, way, hit); }, () => now);
  walls.forEach(([x, z, width = 3], i) => {
    const shape = new SolidShape([new THREE.PlaneGeometry(width, 3)]);
    grid.put(String(i), { shape: () => shape, matrix: new THREE.Matrix4().makeTranslation(x, 1, z) }, { x, y: 1, z }, 3);
  });
  const at = (time: number, focus = FOCUS): number => { now = time; return Number(finder.free(focus, BACK, 10).toFixed(2)); };
  return { grid, at, walls: finder };
}

test('the way is free up to the first wall, and all of it without one', () => {
  assert.equal(setup().at(0), 10);
  assert.equal(setup([0, 6], [0, 2]).at(0), 1.9);
  assert.equal(setup([0, 12]).at(0), 10, 'behind the camera');
});

test('zooming out in the open meets no wall', () => {
  let now = 0;
  const { walls } = setup(), clock = new CameraWalls((from, way, hit) => { walls['cast'](from, way, hit); }, () => now);
  for (let distance = 4; distance < 40; distance *= 1.05, now += 7) assert.equal(clock.free(FOCUS, BACK, distance), distance);
});

test('what covers a side of the body counts, and what is beside him does not', () => {
  assert.equal(setup([1.8, 4]).at(0), 3.9);
  assert.equal(setup([2, 4]).at(0), 10);
});

test('a wall right beside the player is not in the way', () => {
  const { grid, at } = setup();
  const side = new SolidShape([new THREE.PlaneGeometry(20, 3).rotateY(Math.PI / 2)]);
  grid.put('side', { shape: () => side, matrix: new THREE.Matrix4().makeTranslation(0.2, 1, 0) }, { x: 0.2, y: 1, z: 0 }, 10);
  assert.equal(at(0), 10);
});

test('a pillar that he runs past cuts nothing, a wall does', () => {
  const pillar = setup([0, 2, 0.05]);
  // Seven metres per second, from the left to the right of it.
  for (let time = 0; time <= 600; time += 10) assert.equal(pillar.at(time, new THREE.Vector3(-1.8 + time * 0.007, 1, 0)), 10, `after ${time} ms`);
  const wall = setup([3, 2, 4]), found: number[] = [];
  for (let time = 0; time <= 600; time += 10) found.push(wall.at(time, new THREE.Vector3(time * 0.006, 1, 0)));
  const first = found.indexOf(1.9) * 10;
  // The right side of the body is behind it after 109 ms.
  assert.ok(first >= 220 && first <= 250, `after ${first} ms`);
  assert.ok(found.slice(first / 10).every(free => free === 1.9));
});

test('a doorway between two walls does not bring them back', () => {
  const { at } = setup([-2.5, 2, 4], [2.5, 2, 4]);
  for (let time = 0; time <= 800; time += 10) assert.equal(at(time, new THREE.Vector3(-2.4 + time * 0.006, 1, 0)), 1.9, `after ${time} ms`);
});

test('the wall comes back after he was free for half a second', () => {
  const { grid, at } = setup([0, 2]);
  for (let time = 0; time <= 300; time += 20) at(time);
  grid.remove('0');
  let back = 320;
  while (at(back) < 10) back += 20;
  assert.ok(back >= 800 && back <= 820, `after ${back - 300} ms`);
});

test('another player starts without the past of the one before', () => {
  const { at } = setup([0, 2]);
  assert.equal(at(0), 1.9);
  assert.equal(at(10, new THREE.Vector3(50, 1, 0)), 10);
});

test('the search for an open place looks at this moment only', () => {
  const { walls } = setup([0, 2]);
  assert.equal(walls.room(FOCUS, BACK, 5, 2.5).toFixed(2), '1.90');
  assert.equal(walls.room(FOCUS, new THREE.Vector3(0, 0, -1), 5, 2.5), 5);
});

test('the view from outside ends at the first wall, and a camera inside a house sees nothing', () => {
  const from = (...walls: [x: number, z: number][]): number => Number(setup(...walls).walls.outside(FOCUS, BACK, 20).toFixed(2));
  assert.equal(from(), 20);
  assert.equal(from([0, 4]), 15.9, 'the base around the explosions');
  assert.equal(from([0, 4], [0, 19]), 0.9);
  assert.equal(from([0, 21]), 20, 'behind the camera');
});
