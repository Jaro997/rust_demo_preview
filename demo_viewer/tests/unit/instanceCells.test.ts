import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { CullView } from '../../src/scene/cullView.ts';
import { createPool, FULL_SIZE, poolOf, type PooledSet } from '../../src/scene/drawPool.ts';
import { InstanceBatch } from '../../src/scene/instanceBatch.ts';
import { flatGroup } from '../../src/scene/modelParts.ts';

const white = new THREE.Color(0xffffff);
const LEVELS = [{ error: 0, triangles: 900_000 }, { error: 0.02, triangles: 500_000 }, { error: 0.1, triangles: 100_000 }];

function model(): THREE.Group {
  const geometry = new THREE.BoxGeometry(2, 2, 2);
  const levels = LEVELS.map((_, k) => {
    const level = k === 0 ? geometry : new THREE.BufferGeometry().copy(geometry);
    level.setDrawRange(0, 36 - k * 6);
    return level;
  });
  return flatGroup([{ geometry, levels, material: new THREE.MeshStandardMaterial(), color: white }]);
}

/** A parent with a pool behind it. Batches below it look at cells. */
function pooledParent(): THREE.Group {
  const parent = new THREE.Group();
  const gl = new Proxy({}, { get: (_, name) => name === 'createBuffer' ? () => ({}) : name === 'getParameter' ? () => null : /^[A-Z_]+$/.test(String(name)) ? name : () => undefined });
  const renderer = { extensions: { has: () => true }, getContext: () => gl, domElement: { addEventListener: () => undefined } };
  assert.ok(createPool(renderer as unknown as THREE.WebGLRenderer, [parent]));
  return parent;
}

interface Insides { readonly sets: readonly ({ readonly pooled?: PooledSet; readonly own?: { readonly slots: Int32Array; readonly count: number } } | undefined)[]; readonly shares?: Float32Array }

/** Key, level, and size of everything that a batch draws. */
function drawn(batch: InstanceBatch): string[] {
  const { sets, shares } = batch as unknown as Insides;
  return sets.flatMap((set, level) => {
    if (set?.pooled) return Array.from(set.pooled.entries.subarray(0, set.pooled.count), entry => `${batch.keys[(entry & 0xffffff) - batch.firstSlot]} ${level} ${entry >>> 24}`);
    const mesh = batch.meshes.slice(sets.slice(0, level).filter(Boolean).length)[0] as THREE.InstancedMesh | undefined;
    if (!set || !mesh) return [];
    // The plain buffers hold matrices, whose middles tell the slots.
    const at = new THREE.Matrix4(), slots = new Map(batch.keys.map((_, slot) => [batch.spheres.subarray(slot * 4, slot * 4 + 3).join(), slot]));
    return Array.from({ length: mesh.count }, (_, i) => {
      mesh.getMatrixAt(i, at);
      const slot = slots.get([at.elements[12], at.elements[13], at.elements[14]].join())!;
      return `${batch.keys[slot]} ${level} ${shares ? Math.max(1, Math.round(shares[slot] * FULL_SIZE)) : FULL_SIZE}`;
    });
  }).sort();
}

test('a batch in cells draws what a look at every instance finds, also while instances come, move, and go', () => {
  let seed = 7;
  const random = (): number => (seed = Math.imul(seed, 48_271) >>> 0) / 2 ** 32;
  const cells = new InstanceBatch(pooledParent(), model(), 'none', LEVELS), plain = new InstanceBatch(new THREE.Group(), model(), 'none', LEVELS);
  const place = new THREE.Matrix4(), size = new THREE.Vector3();
  const put = (key: string, reach: number): void => {
    place.makeTranslation((random() - 0.5) * reach, (random() - 0.5) * 60, (random() - 0.5) * reach).scale(size.setScalar(random() < 0.2 ? 1 + random() * 3 : 1));
    for (const batch of [cells, plain]) batch.set(key, place, white);
  };
  const camera = new THREE.PerspectiveCamera(60, 1.6, 0.1, 5000), view = new CullView();
  let seen = 0, small = 0, coarse = 0;
  for (let step = 0; step < 120; step++) {
    if (step === 70) for (const batch of [cells, plain]) batch.clear();
    // The first pictures have so few that the batch is one cell.
    for (let i = 0; i < (step < 10 ? 4 : 40); i++) put(`${Math.floor(random() * 2500)}`, step % 3 ? 900 : 90);
    for (let i = 0; i < 9; i++) for (const batch of [cells, plain]) batch.remove(batch.keys[Math.floor(i * batch.count / 9)] ?? '');
    const limits = { pixels: step % 40 < 30 ? 4 : 0, reach: step % 50 < 40 ? Infinity : 260, deviation: 0.5 };
    for (const batch of [cells, plain]) batch.setLimits(limits);
    camera.position.set(Math.sin(step / 9) * 200, 12, Math.cos(step / 7) * 200);
    camera.rotation.y = step / 5;
    view.update(camera, 1080, 0.5);
    for (const batch of [cells, plain]) batch.cull(view);
    const found = drawn(cells);
    assert.deepEqual(found, drawn(plain), `picture ${step}`);
    seen += found.length;
    small += found.filter(entry => !entry.endsWith(` ${FULL_SIZE}`)).length;
    coarse += found.filter(entry => !entry.includes(' 0 ')).length;
  }
  assert.ok(seen > 2000 && small > 50 && coarse > 500, `the views show enough: ${seen}, ${small}, ${coarse}`);
});

test('a batch in cells reports a change only when something is on the screen', () => {
  const batch = new InstanceBatch(pooledParent(), model(), 'none', LEVELS);
  const camera = new THREE.PerspectiveCamera(60, 1.6, 0.1, 5000), view = new CullView();
  view.update(camera, 1080, 0.5);
  batch.set('front', new THREE.Matrix4().makeTranslation(0, 0, -10), white);
  assert.equal(batch.cull(view), true);
  assert.equal(batch.cull(view), false, 'nothing has changed');
  batch.remove('front');
  assert.equal(batch.cull(view), true, 'it has to go from the screen');
  batch.set('behind', new THREE.Matrix4().makeTranslation(0, 0, 10), white);
  assert.equal(batch.cull(view), false);
  assert.equal(batch.visibleCount, 0);
});

test('hidden instances do not draw, and the others keep their level', () => {
  const parent = pooledParent(), batch = new InstanceBatch(parent, model(), 'none', LEVELS), place = new THREE.Matrix4();
  for (let i = 0; i < 2000; i++) batch.set(`${i}`, place.makeTranslation(i % 50 * 6 - 150, 0, -Math.floor(i / 50) * 6), white);
  const { sight } = poolOf(parent)!, camera = new THREE.PerspectiveCamera(60, 1.6, 0.1, 5000), view = new CullView();
  camera.position.set(0, 20, 100);
  view.update(camera, 1080, 0.5);
  batch.cull(view);
  const all = drawn(batch);
  assert.equal(batch.cull(view), false, 'nothing changed');
  const slots = batch.keys.map((_, slot) => slot).filter(slot => slot % 3 === 0);
  for (const slot of slots) sight.hidden[batch.firstSlot + slot] = 1;
  batch.sighted = true;
  assert.equal(batch.cull(view), true);
  assert.deepEqual(drawn(batch), all.filter(entry => parseInt(entry) % 3 !== 0));
  // A change makes a hidden instance visible again.
  batch.set('3', place.makeTranslation(0, 0, 40), white);
  batch.cull(view);
  assert.ok(drawn(batch).some(entry => entry.startsWith('3 ')));
});
