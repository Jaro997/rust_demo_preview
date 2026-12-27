import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { CullView } from '../../src/scene/cullView.ts';
import { addCaster, CasterSet, castersOf, isRestless, removeCaster, type CasterSource, type ShadowBox, type SunAxes } from '../../src/scene/world/shadowCasters.ts';

// The sun stands straight above: the map lies in the plane of x and z.
const AXES: SunAxes = { right: new THREE.Vector3(1, 0, 0), up: new THREE.Vector3(0, 0, -1), toSun: new THREE.Vector3(0, 1, 0) };
const BOX: ShadowBox = { x: 0, y: 0, depth: 0, half: 10, smallest: 0.5, deviation: 0.1 };
const depth = new THREE.MeshBasicMaterial();
const materials = { for: () => depth };

function source(places: readonly (readonly [number, number, number, number])[], material: THREE.Material = new THREE.MeshStandardMaterial(), errors = [0]): CasterSource & { moves: number } {
  const geometries = errors.map(() => new THREE.PlaneGeometry());
  return {
    parts: [{ geometry: geometries[0], levels: geometries, material, color: new THREE.Color() }],
    levels: errors.map(error => ({ error, triangles: 2 })),
    count: places.length,
    matrices: new Float32Array(places.flatMap(([x, y, z]) => new THREE.Matrix4().makeTranslation(x, y, z).elements)),
    spheres: new Float32Array(places.flat()),
    limits: { pixels: 0, reach: Infinity, deviation: 0 },
    revision: 1,
    moves: 0,
  };
}

test('only instances that touch the square cast, wherever the camera looks', () => {
  const casters = source([[0, 0, 0, 1], [10.5, 0, 0, 1], [12, 0, 0, 1], [0, 0, 11.5, 1], [3, 0, 3, 0.2], [0, 500, 0, 1], [0, -500, 0, 1]]);
  const set = new CasterSet(casters, BOX, materials);
  set.write(set.choose(BOX, AXES, new CullView()));
  assert.equal(set.meshes.length, 1);
  assert.equal(set.meshes[0].count, 3, 'the middle, the one on the edge, and the one far towards the sun');
  const x = (i: number): number => (set.meshes[0].instanceMatrix.array as Float32Array)[i * 16 + 12];
  assert.deepEqual([x(0), x(1), x(2)], [0, 10.5, 0]);
});

test('the contents depend on the instances and not on their order', () => {
  const view = new CullView();
  const contents = (places: Parameters<typeof source>[0]): number => new CasterSet(source(places), BOX, materials).choose(BOX, AXES, view);
  const both = contents([[1, 0, 0, 1], [2, 0, 0, 1]]);
  assert.notEqual(both, 0);
  assert.equal(contents([[2, 0, 0, 1], [1, 0, 0, 1]]), both);
  assert.equal(contents([[2, 0, 0, 1], [50, 0, 0, 1], [1, 0, 0, 1]]), both, 'an instance outside does not count');
  assert.notEqual(contents([[1, 0, 0, 1], [2.01, 0, 0, 1]]), both);
  assert.equal(contents([[50, 0, 0, 1]]), 0);
});

test('glass and wires cast nothing, and a coarse map takes a coarse mesh', () => {
  const view = new CullView();
  for (const material of [new THREE.MeshStandardMaterial({ transparent: true }), new THREE.MeshStandardMaterial({ wireframe: true })]) {
    assert.equal(new CasterSet(source([[0, 0, 0, 1]], material), BOX, materials).choose(BOX, AXES, view), 0);
  }
  const casters = source([[0, 0, 0, 1]], undefined, [0, 0.05, 0.5]);
  const set = new CasterSet(casters, BOX, materials);
  set.write(set.choose(BOX, AXES, view));
  assert.equal(set.meshes[0].geometry, casters.parts[0].levels[1]);
});

test('a model counts as a moving one after its second move', () => {
  const casters = source([[0, 0, 0, 1]]);
  casters.moves = 1;
  assert.equal(isRestless(casters), false, 'an object that lands once stays with the still ones');
  casters.moves = 2;
  assert.equal(isRestless(casters), true);
});

test('casters belong to their parent object until they leave', () => {
  const parent = new THREE.Group();
  const casters = source([]);
  assert.equal(castersOf(parent), undefined);
  addCaster(parent, casters);
  assert.deepEqual([...castersOf(parent)!], [casters]);
  removeCaster(parent, casters);
  assert.equal(castersOf(parent)!.size, 0);
});
