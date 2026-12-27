// What the camera has before it, and what is cut away of that.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { CullView, isOutside } from '../../src/scene/cullView.ts';

/** A camera at the origin that looks along -z. */
function camera(reversed: boolean): THREE.PerspectiveCamera {
  const made = new THREE.PerspectiveCamera(60, 1, 0.1, 5000);
  if (reversed) { Object.assign(made, { _reversedDepth: true }); made.updateProjectionMatrix(); }
  return made;
}
const shows = ({ planes }: CullView, z: number, radius = 0): boolean => !isOutside(planes, 0, 0, z, -radius);

for (const reversed of [false, true]) test(`only what lies wholly before the cut is out${reversed ? ', with reversed depth' : ''}`, () => {
  const view = new CullView(), eye = camera(reversed);
  view.update(eye, 1000, 0, 10);
  assert.deepEqual([-5, -9.9, -10.1, -500].map(z => shows(view, z)), [false, false, true, true]);
  assert.equal(shows(view, -9, 2), true, 'a wall across the plane');
  assert.equal(shows(view, -9, 0.5), false);
  assert.deepEqual([view.cutsAway(0, 0, -9), view.cutsAway(30, 0, -9), view.cutsAway(0, 0, -11)], [true, true, false]);
});

test('without a cut nothing is cut away, also not behind the camera', () => {
  const view = new CullView(), eye = camera(true);
  view.update(eye, 1000);
  assert.deepEqual([shows(view, -0.2), shows(view, 5)], [true, false]);
  assert.equal(view.cutsAway(0, 0, 5), false);
});

test('another cut is another view', () => {
  const view = new CullView(), eye = camera(true);
  assert.equal(view.update(eye, 1000, 0, 3), true);
  assert.equal(view.update(eye, 1000, 0, 3), false);
  const { version } = view;
  assert.equal(view.update(eye, 1000, 0, 4), true);
  assert.equal(view.version, version + 1);
  assert.equal(view.update(eye, 1000, 0, 0), true);
  assert.equal(shows(view, -0.2), true);
});
