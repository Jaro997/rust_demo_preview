import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { nativeQuaternion } from '../../src/scene/poses.ts';
import { groundCover, setGroundCover } from '../../src/scene/world/groundCover.ts';
import { railPlacements } from '../../src/scene/world/rails.ts';
import { parsePrefabScene } from '../../src/scene/world/sceneFile.ts';
import { growthShare, Vegetation } from '../../src/scene/world/vegetation.ts';
import type { GroundData, GroundPath } from '../../src/replay/groundTypes.ts';
import type { DecorPlacement } from '../../src/replay/types.ts';
import { catalog, entity, wall } from './sceneFixtures.ts';

function sceneFile(record: object, places: number[], magic = 0x53504452): ArrayBuffer {
  let json = JSON.stringify(record);
  while (json.length % 4) json += ' ';
  const file = new ArrayBuffer(16 + json.length + places.length * 4);
  new Uint32Array(file, 0, 4).set([magic, 1, json.length, 0]);
  new Uint8Array(file, 16).set(new TextEncoder().encode(json));
  new Float32Array(file, 16 + json.length).set(places);
  return file;
}

test('a prefab scene gives its models and their places', () => {
  const group = { model: 'a', center: [0, 0, 0], radius: 1, first: 0, count: 1 };
  const record = { path: 'p', center: [0, 1, 0], radius: 2, shell: null, groups: [group] };
  const places = [1, 0, 0, 0, 1, 0, 0, 0, 1, 5, 6, 7];
  const scene = parsePrefabScene(sceneFile(record, places));
  assert.deepEqual([...scene.places], places);
  assert.deepEqual(scene.groups, [group]);
  assert.throws(() => parsePrefabScene(sceneFile(record, places, 1)), /invalid prefab scene/);
  assert.throws(() => parsePrefabScene(sceneFile({ ...record, groups: [{ ...group, count: 2 }] }, places)), /invalid prefab scene/);
  assert.throws(() => parsePrefabScene(sceneFile({ ...record, groups: [] }, places)), /invalid prefab scene/);
  assert.throws(() => parsePrefabScene(new ArrayBuffer(8)), /invalid prefab scene/);
});

const path = (kind: GroundPath['kind'], nodes: number[]): GroundPath => ({ kind, width: 4, tier: 0, loop: false, nodes: new Float32Array(nodes) });

test('rail tiles follow the path and touch each other', () => {
  const tiles = railPlacements([
    path('road', [0, 0, 0, 100, 0, 0]),
    path('rail', [0, 10, 0, 40, 10, 0, 40, 25, 60]),
  ]);
  const [long, short] = [3750913262, 1961961876];
  assert.deepEqual(tiles.map(tile => tile.prefabId), [long, long, short, long, long, long], 'the bend takes a short tile');
  const ends = tiles.map(({ prefabId, position, rotation, scale }) => new THREE.Vector3(0, 0, -(prefabId === long ? 18 : 9) * scale[2]).applyQuaternion(nativeQuaternion(rotation)).add(new THREE.Vector3(...position)));
  tiles.slice(1).forEach((tile, index) => assert.ok(ends[index].distanceTo(new THREE.Vector3(...tile.position)) < 1e-3));
  assert.ok(ends[5].distanceTo(new THREE.Vector3(40, 25, 60)) < 1e-3);
  assert.deepEqual(railPlacements([path('rail', [0, 0, 0, 3, 0, 0]), path('rail', [0, 0, 0])]), []);
});

test('only plants and ores of the demo join the landscape', () => {
  const pine = 55;
  const folder = 'assets/bundled/prefabs/autospawn/resource/';
  const known = { ...catalog, prefabs: { ...catalog.prefabs, [pine]: { name: 'pine', path: `${folder}v3_arctic_forest/pine.prefab`, category: 'excluded' as const, kind: 'none' as const } } };
  const shown = new Map<string, DecorPlacement>();
  const plants = new Vegetation(known, { add: (key, placement) => { shown.set(key, placement); }, remove: key => { shown.delete(key); } }, null);
  plants.setSnapshot([entity('1:0', pine), entity('2:0', wall), entity('3:0', pine)]);
  assert.deepEqual([...shown.keys()], ['entity 1:0', 'entity 3:0']);
  assert.deepEqual(shown.get('entity 1:0'), { prefabId: pine, position: [1, 2, 3], rotation: [0, 0, 0], scale: [1, 1, 1], spawned: { share: growthShare([1, 2, 3], 0), stage: 0 } });
  plants.applyDelta({ changed: [entity('3:0', pine, [9, 9, 9]), entity('4:0', pine)], removed: ['1:0'] });
  assert.deepEqual([...shown.keys()], ['entity 3:0', 'entity 4:0']);
  assert.deepEqual(shown.get('entity 3:0')?.position, [9, 9, 9]);
  plants.setSnapshot([]);
  assert.equal(shown.size, 0);
});

test('the ground cover has the colour of the ground below', async () => {
  const side = 4;
  const splat = new Uint8Array(side * side * 4);
  // Snow in the eastern half, sand in the western one.
  for (let texel = 0; texel < side * side; texel++) splat[texel * 4 + (texel % side < 2 ? 2 : 1)] = 255;
  const ground: GroundData = {
    worldSize: 1000, heightScale: 1, heightOffset: 0, heightSide: 2, heights: new Int16Array(4), splatSide: side, splat0: splat, splat1: new Uint8Array(side * side * 4),
    biomeSide: 1, biome: new Uint8Array([0, 0, 0, 255]), waterSide: 2, water: new Int16Array(4), paths: [],
  };
  assert.equal(await setGroundCover(ground), true);
  assert.equal(groundCover.groundCoverScale.value, 1 / 1000);
  const { data, width } = (groundCover.groundCover.value as THREE.DataTexture).image as { data: Uint8Array; width: number };
  const texel = (x: number): number[] => [...data.slice(x * 4, x * 4 + 3)];
  assert.ok(texel(width - 1).every((value, k) => value > texel(0)[k]), 'snow is brighter than sand');
  assert.equal(await setGroundCover(ground), false, 'the same ground changes nothing');
  assert.equal(await setGroundCover(null), true);
  assert.equal(groundCover.groundCoverScale.value, 0);
});
