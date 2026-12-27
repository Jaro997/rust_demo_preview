import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { between, goesOn, type Shot } from '../../src/scene/world/middle.ts';

function shot(x: number, yaw: number, ms: number, cut = 0, fov = 60): Shot {
  const camera = new THREE.PerspectiveCamera(fov, 16 / 9, 0.1, 30_000);
  camera.position.set(x, 2, 3);
  camera.rotation.y = THREE.MathUtils.degToRad(yaw);
  camera.updateMatrixWorld();
  return { camera, ms, cut };
}

test('two pictures that follow each other have one between them', () => {
  const before = shot(0, 0, 1000);
  assert.ok(goesOn(before, shot(0, 0, 1000)), 'only the camera or a light can have changed');
  assert.ok(goesOn(before, shot(0.3, 5, 1010, 0, 58)));
});

test('nothing comes between pictures of different things', () => {
  const before = shot(0, 0, 1000);
  assert.ok(!goesOn(before, shot(0, 0, 1010, 1)), 'a cut');
  assert.ok(!goesOn(before, shot(0, 0, 990)), 'back in time');
  assert.ok(!goesOn(before, shot(0, 0, 3000)), 'far ahead in time');
  assert.ok(!goesOn(before, shot(20, 0, 1010)), 'another place');
  assert.ok(!goesOn(before, shot(0, 60, 1010)), 'another direction');
  assert.ok(!goesOn(before, shot(0, 0, 1010, 0, 20)), 'through a sight');
});

test('the camera in the middle is half way in place, direction, and lens', () => {
  const a = shot(0, 0, 0), b = shot(1, 10, 10, 0, 50);
  const middle = between(a.camera, b.camera, 0.5, new THREE.PerspectiveCamera());
  assert.ok(Math.abs(middle.position.x - 0.5) < 1e-9);
  assert.ok(Math.abs(THREE.MathUtils.radToDeg(middle.quaternion.angleTo(a.camera.quaternion)) - 5) < 1e-6);
  const lens = (camera: THREE.Camera): number => camera.projectionMatrix.elements[5];
  assert.ok(Math.abs(lens(middle) - (lens(a.camera) + lens(b.camera)) / 2) < 1e-6);
  assert.ok(Math.abs(middle.matrixWorld.elements[12] - 0.5) < 1e-9, 'ready to use');
});

test('a point keeps its place in the middle when the camera stands', () => {
  const { camera } = shot(4, 30, 0), middle = between(camera, camera, 0.5, new THREE.PerspectiveCamera());
  const point = (eye: THREE.Camera): number[] => new THREE.Vector3(1, 3, -40).project(eye).toArray();
  point(middle).forEach((value, i) => assert.ok(Math.abs(value - point(camera)[i]) < 1e-9));
});
