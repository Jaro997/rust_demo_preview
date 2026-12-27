import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { aimShift } from '../../src/scene/players/viewKit.ts';

const EYE = new THREE.Vector3(0.1, -0.05, 0.2), TARGET = new THREE.Vector3(0.15, 0, 1.2), UP = new THREE.Vector3(0, 1, 0);

test('a sight at the eye lies in the middle of the picture', () => {
  const shift = aimShift(EYE, TARGET, UP, 1, new THREE.Matrix4());
  assert.ok(EYE.clone().applyMatrix4(shift).length() < 1e-9);
  const target = TARGET.clone().applyMatrix4(shift);
  assert.ok(Math.hypot(target.x, target.y) < 1e-9);
  assert.ok(Math.abs(target.z - EYE.distanceTo(TARGET)) < 1e-9);
});

test('on the way the eye goes straight, and at the hip nothing moves', () => {
  assert.ok(aimShift(EYE, TARGET, UP, 0, new THREE.Matrix4()).equals(new THREE.Matrix4()));
  const half = EYE.clone().applyMatrix4(aimShift(EYE, TARGET, UP, 0.5, new THREE.Matrix4()));
  assert.ok(half.distanceTo(EYE.clone().multiplyScalar(0.5)) < 1e-9);
});
