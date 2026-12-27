// What stops a look.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { castGround } from '../../src/scene/solids/groundRay.ts';
import { SolidGrid } from '../../src/scene/solids/solidGrid.ts';
import { SolidShape, type Hit } from '../../src/scene/solids/solidShape.ts';

const hitUpTo = (distance: number): Hit => ({ distance, x: 0, y: 0, z: 0 });
/** The same numbers in every run. */
const dice = (seed: number): (() => number) => () => (seed = (seed * 16807) % 2147483647) / 2147483647;

/** A wall of 3 m by 3 m with a window of 1 m by 1 m in its middle, 0.2 m thick. */
function windowWall(): THREE.BufferGeometry {
  const shape = new THREE.Shape([new THREE.Vector2(-1.5, -1.5), new THREE.Vector2(1.5, -1.5), new THREE.Vector2(1.5, 1.5), new THREE.Vector2(-1.5, 1.5)]);
  shape.holes.push(new THREE.Path([new THREE.Vector2(-0.5, -0.5), new THREE.Vector2(-0.5, 0.5), new THREE.Vector2(0.5, 0.5), new THREE.Vector2(0.5, -0.5)]));
  return new THREE.ExtrudeGeometry(shape, { depth: 0.2, bevelEnabled: false });
}

test('a look goes through the opening of a window and not through its frame', () => {
  const wall = new SolidShape([windowWall()]), way = new THREE.Vector3(0, 0, 1);
  const at = (x: number, y: number): number => { const hit = hitUpTo(100); wall.cast(new THREE.Vector3(x, y, -5), way, hit); return hit.distance; };
  assert.equal(at(0, 0), 100);
  assert.equal(at(0.49, -0.49), 100);
  assert.equal(at(0.51, 0), 5);
  assert.equal(at(1.4, 1.4), 5);
  assert.equal(at(1.6, 0), 100, 'beside the wall');
});

test('the boxes find the same triangle as a test of all of them', () => {
  const next = dice(7), shape = new THREE.TorusKnotGeometry(2, 0.6, 90, 12), solid = new SolidShape([shape]);
  const mesh = new THREE.Mesh(shape, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
  let hits = 0;
  for (let i = 0; i < 1000; i++) {
    const from = new THREE.Vector3(next() * 10 - 5, next() * 10 - 5, next() * 10 - 5), way = new THREE.Vector3(next() - 0.5, next() - 0.5, next() - 0.5).normalize();
    const expected = new THREE.Raycaster(from, way).intersectObject(mesh)[0], hit = hitUpTo(50);
    assert.equal(solid.cast(from, way, hit), expected !== undefined, `ray ${i}`);
    if (!expected) continue;
    hits++;
    assert.ok(Math.abs(hit.distance - expected.distance) < 1e-4, `ray ${i}: ${hit.distance} is not ${expected.distance}`);
    const normal = new THREE.Vector3(hit.x, hit.y, hit.z).normalize();
    assert.ok(Math.abs(Math.abs(normal.dot(expected.face!.normal)) - 1) < 1e-4);
  }
  assert.ok(hits > 50, String(hits));
});

test('a shape without triangles stops nothing', () => {
  assert.equal(new SolidShape([]).cast(new THREE.Vector3(), new THREE.Vector3(0, 0, 1), hitUpTo(5)), false);
});

/** Boxes of 1 m at random places, turned and enlarged. */
function boxes(count: number, seed: number, side: number): { grid: SolidGrid; meshes: THREE.Mesh[] } {
  const next = dice(seed), grid = new SolidGrid(side), geometry = new THREE.BoxGeometry(), shape = new SolidShape([geometry]);
  const meshes = Array.from({ length: count }, (_, i) => {
    const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
    mesh.position.set(next() * 120 - 60, next() * 40 - 10, next() * 120 - 60);
    mesh.rotation.set(next() * 6, next() * 6, next() * 6);
    mesh.scale.setScalar(1 + next() * 3);
    mesh.updateMatrixWorld();
    grid.put(String(i), { shape: () => shape, matrix: mesh.matrixWorld }, mesh.position, 4);
    return mesh;
  });
  return { grid, meshes };
}

for (const side of [3, 8]) test(`the cells of ${side} m on the way of a ray hold all that it can hit`, () => {
  const { grid, meshes } = boxes(600, 11, side), next = dice(3);
  const same = (): void => {
    for (let i = 0; i < 300; i++) {
      const from = new THREE.Vector3(next() * 160 - 80, next() * 40 - 10, next() * 160 - 80), way = new THREE.Vector3(next() - 0.5, (next() - 0.5) * (i % 3), next() - 0.5).normalize();
      const expected = new THREE.Raycaster(from, way).intersectObjects(meshes)[0], hit = hitUpTo(300);
      grid.cast(from, way, hit);
      assert.ok(Math.abs(hit.distance - (expected?.distance ?? 300)) < 1e-3, `ray ${i}: ${hit.distance} is not ${expected?.distance}`);
      if (expected) assert.ok(Math.abs(new THREE.Vector3(hit.x, hit.y, hit.z).normalize().dot(expected.face!.normal.clone().transformDirection(expected.object.matrixWorld))) > 0.999);
    }
  };
  same();
  for (let i = 0; i < 100; i++) grid.remove(String(i));
  meshes.splice(0, 100);
  assert.equal(grid.size, 500);
  same();
});

test('a thing that has moved or changed its shape counts at its new place', () => {
  const grid = new SolidGrid(8), small = new SolidShape([new THREE.BoxGeometry()]), large = new SolidShape([new THREE.BoxGeometry(4, 4, 4)]);
  const from = new THREE.Vector3(), way = new THREE.Vector3(1, 0, 0);
  const first = (): number => { const hit = hitUpTo(100); grid.cast(from, way, hit); return hit.distance; };
  let shape: SolidShape | undefined = small;
  const put = (x: number, z: number): void => { grid.put('a', { shape: () => shape, matrix: new THREE.Matrix4().makeTranslation(x, 0, z) }, { x, y: 0, z }, 3); };
  put(20, 0);
  assert.equal(first(), 19.5);
  put(20.2, 0);
  assert.ok(Math.abs(first() - 19.7) < 1e-5, 'in the same cells');
  put(60, 0);
  assert.equal(first(), 59.5);
  shape = large;
  assert.equal(first(), 58);
  shape = undefined;
  assert.equal(first(), 100, 'an open door');
  shape = small;
  put(60, 30);
  assert.equal(first(), 100, 'beside the way');
});

test('straight down and along an axis no cell is left out', () => {
  const grid = new SolidGrid(8), shape = new SolidShape([new THREE.BoxGeometry(6, 0.2, 6)]);
  grid.put('floor', { shape: () => shape, matrix: new THREE.Matrix4() }, { x: 0, y: 0, z: 0 }, 4);
  const hit = hitUpTo(100);
  grid.cast(new THREE.Vector3(2, 10, -2), new THREE.Vector3(0, -1, 0), hit);
  assert.ok(Math.abs(hit.distance - 9.9) < 1e-5);
});

test('the ground stops a look, and not that of somebody in a cave', () => {
  const hill = (x: number): number | null => x > 200 ? null : Math.max(0, 10 - Math.abs(x - 50));
  const cast = (y: number, way: THREE.Vector3, x = 0): Hit => { const hit = hitUpTo(300); castGround(hill, { x, y, z: 0 }, way.normalize(), hit); return hit; };
  const ahead = cast(1.6, new THREE.Vector3(1, 0, 0));
  assert.ok(Math.abs(ahead.distance - 41.6) < 0.05, String(ahead.distance));
  assert.ok(ahead.x < 0 && ahead.y > 0, 'the slope looks back');
  assert.equal(cast(10.5, new THREE.Vector3(1, 0, 0)).distance, 300, 'over the hill');
  const down = cast(1.5, new THREE.Vector3(1, -1, 0));
  assert.ok(Math.abs(down.distance - 1.5 * Math.SQRT2) < 0.02, String(down.distance));
  assert.equal(cast(5, new THREE.Vector3(1, 0, 0), 50).distance, 300, 'below the hill');
  assert.equal(cast(1, new THREE.Vector3(1, -1, 0), 250).distance, 300, 'beside the map');
});
