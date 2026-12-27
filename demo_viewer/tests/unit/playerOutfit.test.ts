import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { setPaint, WHITE } from '../../src/scene/localMaterial.ts';
import { hang, placeOf } from '../../src/scene/players/holster.ts';
import { watchTextures } from '../../src/scene/players/painter.ts';
import { finish, merging, placing, simplify, tilesFor, type Shape } from '../../src/scene/players/pieces.ts';
import { buildTime, FIGURE_LIMITS } from '../../src/scene/players/quality.ts';
import type { Held, Shift, Wear } from '../../src/scene/players/rig.ts';

const NONE = [0, 0, 0, 1] as const;
const HALF = [0, 0, 1, 0] as const;
const held = (more: Partial<Held> = {}): Held => ({
  model: 'gun', bone: 'r_prop', clips: {}, slot: 0, right: false, muzzle: null, repeat: 0, arms: null, sprint: null, sockets: {},
  holster: { bone: 'spine3', position: [0, -0.1, 0], rotation: NONE }, backpackHolster: { bone: 'spine3', position: [0.1, 0, 0], rotation: HALF }, ...more,
});
const wear = (backpack: boolean, ...shifts: Shift[]): Wear => ({ male: null, female: null, hidesSkin: 0, hidesHair: 0, hairShape: 0, backpack, shifts, gloves: null });
const shift = (slot: number, priority: number, x: number): Shift => ({ slot, priority, position: [x, 0, 0], rotation: HALF, right: [[-x, 0, 0], NONE] });
const parts = (found: ReturnType<typeof hang>): { at: number[]; turn: number[] } => {
  assert.ok(found);
  const at = new THREE.Vector3(), turn = new THREE.Quaternion();
  found.offset.decompose(at, turn, new THREE.Vector3());
  return { at: at.toArray().map(v => Math.round(v * 1000) / 1000 + 0), turn: turn.toArray().map(v => Math.round(Math.abs(v) * 1000) / 1000) };
};

test('clothes and backpacks move what hangs on a player', () => {
  assert.equal(hang(held({ holster: null, backpackHolster: null }), []), null);
  assert.deepEqual(parts(hang(held(), [])).at, [0, -0.1, 0]);
  // The highest priority wins, and other places of the body do not matter.
  assert.deepEqual(parts(hang(held(), [wear(false, shift(0, 0, 1)), wear(false, shift(0, 10, 2)), wear(false, shift(1, 99, 3))])).at, [2, -0.1, 0]);
  // The turn of the backpack comes after the one of the thing.
  assert.deepEqual(parts(hang(held(), [wear(true, shift(0, 50, 2))])), { at: [2.1, 0, 0], turn: [0, 0, 0, 1] });
  assert.deepEqual(parts(hang(held({ right: true }), [wear(true, shift(0, 50, 2))])), { at: [-1.9, 0, 0], turn: [0, 0, 1, 0] });
});

test('a backpack has room for a weapon and a tool', () => {
  const gun = held(), tool = held({ right: true });
  assert.equal(placeOf(gun, false), placeOf(tool, false));
  assert.notEqual(placeOf(gun, true), placeOf(tool, true));
  assert.equal(placeOf(held({ slot: 1, right: true }), true), 1);
});

test('the tiles of a player do not overlap, and large clothes get large ones', () => {
  for (const areas of [[1], [1, 1, 1, 1, 1, 1, 1], [2, 0.01, 0.5, 0.5, 0.001, 1.3, 0.1, 0.1, 0.04, 0.9, 0.2], Array.from({ length: 40 }, (_, i) => i / 40)]) {
    const tiles = tilesFor(areas), cells = new Set<string>();
    assert.equal(tiles.length, areas.length);
    for (const { x, y, size } of tiles) {
      assert.ok(x >= 0 && y >= 0 && x + size <= 1.0001 && y + size <= 1.0001);
      for (let a = 0; a < size * 16; a++) for (let b = 0; b < size * 16; b++) {
        const cell = `${Math.round(x * 16) + a},${Math.round(y * 16) + b}`;
        assert.ok(!cells.has(cell), `${cell} has two owners`);
        cells.add(cell);
      }
    }
    areas.forEach((area, i) => { areas.forEach((other, k) => { if (area > other) assert.ok(tiles[i].size >= tiles[k].size); }); });
  }
});

test('a player far away is one mesh of clothes and carried things', () => {
  const cloth = new THREE.PlaneGeometry(1, 1);
  cloth.setAttribute('skinIndex', new THREE.BufferAttribute(new Uint8Array([3, 0, 0, 0, 3, 0, 0, 0, 3, 0, 0, 0, 3, 0, 0, 0]), 4));
  cloth.setAttribute('skinWeight', new THREE.BufferAttribute(new Uint8Array(16).fill(64), 4, true));
  const material = new THREE.MeshStandardMaterial();
  const shapes: Shape[] = [{ geometry: cloth, material }, { geometry: new THREE.PlaneGeometry(1, 1), material, bone: 5, place: new THREE.Matrix4().makeTranslation(10, 0, 0) }];
  const placements = finish(placing(shapes, () => false)), place = { x: 0.5, y: 0.25, size: 0.25 };
  const { geometry, fine, coarse } = finish(merging(placements, place, 7));
  const { position, uv, skinIndex, skinWeight, paint } = geometry.attributes;
  assert.equal(position.count, 8);
  assert.equal(fine, 12);
  assert.equal(geometry.index!.count, fine + coarse);
  assert.equal(Math.max(...geometry.index!.array), 7);
  for (let i = 0; i < 8; i++) {
    assert.ok(i < 4 ? position.getX(i) < 1 : position.getX(i) > 9);
    // The shader gets the number of the bone and of the player as a share of 255.
    assert.equal(Math.round(skinIndex.getX(i) * 255), i < 4 ? 3 : 5);
    assert.equal(Math.round(paint.getW(i) * 255), 7);
    const { x, y, size } = placements[i < 4 ? 0 : 1].tile, left = place.x + x * place.size, top = place.y + y * place.size, side = size * place.size;
    assert.ok(uv.getX(i) > left && uv.getX(i) < left + side && uv.getY(i) > top && uv.getY(i) < top + side);
  }
  assert.equal(skinWeight.getX(4), 1);
});

test('only the triangles that a level draws become part of the mesh', () => {
  const plane = new THREE.PlaneGeometry(1, 1, 4, 4);
  plane.setDrawRange(6, 12);
  const [{ piece }] = finish(placing([{ geometry: plane, material: new THREE.MeshStandardMaterial(), bone: 0, place: new THREE.Matrix4() }], () => false));
  assert.equal(piece.index.length, 12);
});

test('each step of the quality draws at least as much as the one below', () => {
  const steps = [FIGURE_LIMITS.low, FIGURE_LIMITS.medium, FIGURE_LIMITS.high, FIGURE_LIMITS.ultra];
  steps.slice(1).forEach((limits, i) => {
    const below = steps[i];
    for (const name of ['full', 'fine', 'smooth', 'jump'] as const) assert.ok(limits[name] <= below[name], name);
    for (const name of ['most', 'mostFine', 'figures', 'shadows'] as const) assert.ok(limits[name] >= below[name], name);
  });
});

test('slow pictures give more time to the meshes of players, up to a limit', () => {
  assert.equal(buildTime(4, 0), 1.1);
  assert.equal(buildTime(4, 20), 2.5);
  assert.ok(buildTime(55, 0) > 6 && buildTime(55, 0) < 8);
  assert.equal(buildTime(5000, 0), 8);
  assert.equal(buildTime(5000, 20), 12);
});

test('corners that are close together become one', () => {
  const dense = new THREE.PlaneGeometry(0.1, 0.1, 20, 20);
  const kept = simplify(dense, 0.05);
  assert.ok(kept.length > 0 && kept.length < dense.index!.count / 10);
  assert.equal(kept.length % 3, 0);
});

test('a texture that comes after the picture is noticed', () => {
  const material = new THREE.MeshStandardMaterial(), uniforms = { occlusionMap: { value: WHITE }, surfaceMap: { value: WHITE } };
  setPaint(material, uniforms);
  const shapes = [{ geometry: new THREE.PlaneGeometry(), material }], faded = watchTextures(shapes);
  assert.equal(faded(), false);
  uniforms.occlusionMap.value = new THREE.Texture() as typeof WHITE;
  assert.equal(faded(), true);
  assert.equal(watchTextures(shapes)(), false);
});
