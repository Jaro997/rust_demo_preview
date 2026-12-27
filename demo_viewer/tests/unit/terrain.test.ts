import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { NO_WATER, type GroundData, type GroundPath } from '../../src/replay/groundTypes.ts';
import { applyTerrainOptions } from '../../src/scene/terrainLayer.ts';
import '../../src/scene/world/atmosphere.ts';
import { groundHeightAt, waterLevels } from '../../src/scene/world/groundMaps.ts';
import { MORPH_START, PATCH_CELLS, REACH, inView, patchGrid, patchRanges, selectPatches } from '../../src/scene/world/groundPatches.ts';
import { ROAD_NODES_WIDTH, roadMap } from '../../src/scene/world/roadMap.ts';
import { waterTiles } from '../../src/scene/world/water.ts';

const side = 513;

/** A map of 1000 m whose height is one metre per 32 columns, with a level of the water
 * given per point of a grid. */
function ground(waterSide = 65, level: (column: number, row: number) => number = () => NO_WATER): GroundData {
  const heights = Int16Array.from({ length: side * side }, (_, index) => Math.floor((index % side) / 32) * 100);
  return {
    worldSize: 1000, heightSide: side, heights, heightScale: 0.01, heightOffset: 0,
    waterSide, water: Int16Array.from({ length: waterSide * waterSide }, (_, index) => level(index % waterSide, Math.floor(index / waterSide))),
    paths: [],
  } as unknown as GroundData;
}

test('the height of the ground lies between its samples, with x mirrored', () => {
  const data = ground();
  assert.equal(groundHeightAt(data, 499.9, 0), 0);
  assert.ok(Math.abs(groundHeightAt(data, -499, 0)! - 15.488) < 1e-9);
  // Native x of -437.5 m is column 32, where the first step of a metre ends.
  assert.ok(Math.abs(groundHeightAt(data, 438.4765625, 12)! - 0.5) < 1e-9);
  assert.equal(groundHeightAt(data, 501, 0), null);
  assert.equal(groundHeightAt(data, 0, -500.1), null);
});

test('patches cover the map once and neighbours fit together', () => {
  const cells = 2048, size = 4000, metres = size / cells, sizes = 7, across = cells / PATCH_CELLS;
  for (const eye of [{ x: 0, y: 2, z: 0 }, { x: 431, y: 30, z: -77 }, { x: -1900, y: 5, z: 1900 }, { x: 10, y: 900, z: 10 }]) {
    const level = new Int8Array(across ** 2).fill(-1);
    selectPatches(size, cells, sizes, eye, () => true, (patch, column, row) => {
      const wide = 2 ** patch;
      for (let j = 0; j < wide; j++) {
        for (let i = 0; i < wide; i++) {
          const at = (row * wide + j) * across + column * wide + i;
          assert.equal(level[at], -1, 'covered twice');
          level[at] = patch;
        }
      }
    });
    assert.ok(level.every(value => value >= 0), 'a place without ground');
    // Where two sizes meet, the finer one has fully taken the shape of the coarser
    // one, and that one has not begun to change.
    const meet = (a: number, b: number, x: number, z: number): void => {
      if (a === b) return;
      const away = Math.max(eye.y, Math.hypot(size / 2 - x * metres - eye.x, z * metres - size / 2 - eye.z));
      const unit = (patch: number): number => away / (PATCH_CELLS * 2 ** patch * metres);
      assert.equal(Math.abs(a - b), 1);
      assert.ok(unit(Math.min(a, b)) >= REACH, 'the finer patch still has its own shape');
      assert.ok(unit(Math.max(a, b)) <= MORPH_START, 'the coarser patch already changes');
    };
    for (let row = 0; row < across; row++) {
      for (let column = 0; column < across; column++) {
        for (let step = 0; step <= PATCH_CELLS; step++) {
          const own = level[row * across + column]!, x = column * PATCH_CELLS, z = row * PATCH_CELLS;
          if (column) meet(level[row * across + column - 1]!, own, x, z + step);
          if (row) meet(level[(row - 1) * across + column]!, own, x + step, z);
        }
      }
    }
  }
});

test('the grid of a patch faces up in the mirrored space', () => {
  const { position, index } = patchGrid();
  assert.equal(index.length, PATCH_CELLS ** 2 * 6);
  const corner = (k: number): THREE.Vector3 => new THREE.Vector3(-position[index[k]! * 3]!, 0, position[index[k]! * 3 + 1]!);
  for (let k = 0; k < index.length; k += 3) {
    const [a, b, c] = [corner(k), corner(k + 1), corner(k + 2)];
    assert.ok(b.sub(a).cross(c.sub(a)).y > 0);
  }
});

test('patches know their lowest and highest metre', () => {
  const ranges = patchRanges(ground());
  assert.deepEqual(ranges.map(range => range.length / 2), [256, 64, 16, 4, 1]);
  assert.deepEqual([...ranges[0]!.slice(0, 4)], [0, 1, 1, 2]);
  assert.deepEqual([...ranges.at(-1)!], [0, 16]);
});

test('a box counts as seen until one plane has all of it behind', () => {
  const box = new THREE.Box3(new THREE.Vector3(0, 0, 0), new THREE.Vector3(2, 2, 2));
  assert.equal(inView(box, [1, 0, 0, -1]), true);
  assert.equal(inView(box, [1, 0, 0, -3]), false);
  assert.equal(inView(box, [-1, 0, 0, -0.5]), false);
});

test('a road is found from every place on it, and crossings keep both roads', () => {
  const road = (nodes: number[], kind: string, width: number, loop = false): GroundPath => ({ kind, width, loop, nodes: Float32Array.from(nodes) }) as unknown as GroundPath;
  const map = roadMap({ worldSize: 256, paths: [
    road([-100, 0, 0, 0, 0, 30, 100, 0, 0], 'road', 10), road([0, 0, -100, 0, 0, 100], 'rail', 4), road([0, 0, 100, 50, 0, 100], 'river', 20),
  ] }, 128);
  const distance = (number: number, x: number, z: number): number => {
    const [ax, az, , half] = map.nodes.slice(number * 4, number * 4 + 4) as unknown as [number, number, number, number];
    assert.notEqual(half, 0, 'the last node of a road starts no piece');
    const [bx, bz] = map.nodes.slice(number * 4 + 4, number * 4 + 6) as unknown as [number, number];
    const t = Math.min(1, Math.max(0, ((x - ax) * (bx - ax) + (z - az) * (bz - az)) / ((bx - ax) ** 2 + (bz - az) ** 2)));
    return Math.hypot(x - ax - (bx - ax) * t, z - az - (bz - az) * t);
  };
  const pieces = (x: number, z: number): number[] => [...map.pieces.slice((Math.floor((z + 128) / 2) * 128 + Math.floor((x + 128) / 2)) * 2).slice(0, 2)];
  assert.ok(distance(pieces(0, 30)[0]!, 0, 30) < 0.01);
  assert.ok(distance(pieces(-99, 0)[0]!, -99, 0) < 1.5);
  assert.deepEqual(pieces(60, -90), [0, 0]);
  // Where rail and road meet, one number belongs to each.
  const crossing = pieces(0, 29).map(number => Math.sign(map.nodes[number * 4 + 3]!)).sort();
  assert.deepEqual(crossing, [-1, 1]);
  assert.equal(map.nodes.length, map.rows * ROAD_NODES_WIDTH * 4);
});

/** Edges that belong to one triangle only, as sorted pairs of places. */
function openEdges(tiles: readonly THREE.BufferGeometry[]): string[] {
  const edges = new Map<string, number>();
  for (const tile of tiles) {
    const position = tile.getAttribute('position'), index = tile.index!;
    const place = (k: number): string => `${position.getX(index.getX(k)).toFixed(3)},${position.getZ(index.getX(k)).toFixed(3)}`;
    for (let k = 0; k < index.count; k += 3) {
      const [a, b, c] = [0, 1, 2].map(offset => new THREE.Vector3().fromBufferAttribute(position, index.getX(k + offset)));
      assert.ok(b!.clone().sub(a!).cross(c!.clone().sub(a!)).y > 0, 'water faces up');
      for (const [i, j] of [[0, 1], [1, 2], [2, 0]] as const) {
        const edge = [place(k + i), place(k + j)].sort().join(' ');
        edges.set(edge, (edges.get(edge) ?? 0) + 1);
      }
    }
  }
  return [...edges].filter(([, count]) => count !== 2).map(([edge]) => edge);
}

test('the sea has no gaps up to the horizon', () => {
  // Open sea, one lake level in the middle, so large faces meet fine ones.
  const tiles = waterTiles(ground(129, (column, row) => column > 90 && column < 100 && row > 20 && row < 30 ? 300 : 0));
  const far = 500 + 26_000;
  for (const edge of openEdges(tiles)) {
    const numbers = edge.split(/[ ,]/).map(Number);
    assert.ok(numbers.every((value, k) => Math.abs(value) === far || Math.abs(numbers[k ^ 1]!) === far), `open edge ${edge}`);
  }
});

test('the water of a river falls down the slope of its level', () => {
  const tiles = waterTiles(ground(65, (column, row) => 1000 + column * 4 + row * 2)).slice(0, -4);
  const fall = tiles[0].getAttribute('fall');
  // A vertex away from the border. Levels rise with the native x, and the renderer's x points the other way.
  const middle = Math.floor(fall.count / 2);
  assert.ok(fall.getX(middle) > 0 && fall.getY(middle) < 0);
  assert.ok(Math.abs(fall.getX(middle) + 2 * fall.getY(middle)) < 1e-6);
});

test('land has no water, and its level lies below the ground', () => {
  const data = ground(65, column => column < 32 ? 0 : NO_WATER);
  for (const tile of waterTiles(data).slice(0, -4)) {
    tile.computeBoundingBox();
    assert.ok(tile.boundingBox!.min.x > 0, 'native x below zero only');
  }
  const levels = waterLevels(data);
  assert.equal(levels[3], 0);
  assert.equal(levels[64], 16 - 5);
});

test('every material gets the haze and the tone of the world', () => {
  assert.match(THREE.ShaderChunk.tonemapping_fragment, /skyHaze/);
  assert.match(THREE.ShaderChunk.tonemapping_pars_fragment, /biomeGrade/);
  assert.equal(THREE.ShaderChunk.fog_fragment, '');
});

test('terrain options gate visibility and material', () => {
  const surface = { visible: true, material: 'none' } as unknown as THREE.Mesh;
  const wire = { visible: true } as unknown as THREE.Mesh;
  const water = { visible: true };
  const terrain = { surface, wire, water, color: 'color', gray: 'gray' } as unknown as Parameters<typeof applyTerrainOptions>[0];
  applyTerrainOptions(terrain, { visible: false, material: 'gray', wireframe: true });
  assert.equal(surface.visible, false);
  assert.equal(surface.material, 'gray');
  assert.equal(wire.visible, false);
  assert.equal(water.visible, false);
  applyTerrainOptions(terrain, { visible: true, material: 'surface', wireframe: true });
  assert.equal(surface.material, 'color');
  assert.equal(wire.visible, true);
  assert.equal(water.visible, true);
});
