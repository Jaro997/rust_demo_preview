import assert from 'node:assert/strict';
import { test } from 'node:test';
import { groundFromPixels, withGround } from '../../src/replay/groundFromSurface.ts';
import { unpackGround } from '../../src/replay/ground.ts';
import { NO_WATER } from '../../src/replay/groundTypes.ts';
import type { TerrainData } from '../../src/replay/types.ts';
import { groundSample } from './groundSample.ts';

const SIDE = 64;
type Color = readonly [number, number, number];
const GRASS: Color = [110, 138, 76], FOREST: Color = [66, 96, 52], SNOW: Color = [255, 255, 255], ROAD: Color = [86, 86, 90], TRAIL: Color = [139, 114, 84];
const DEEP: Color = [58, 100, 134], SHALLOW: Color = [88, 132, 162], BEACH: Color = [210, 196, 152];
const TEMPERATE: Color = [0.92, 1.02, 0.82], ARID: Color = [1.18, 1.02, 0.72];
const tinted = (color: Color, tint: Color): Color => color.map((value, i) => Math.round(value * tint[i])) as unknown as Color;

/** A map of 640 m, with one paint and one height for each place. */
function guess(paint: (x: number, z: number) => Color, height: (x: number, z: number) => number = () => 10) {
  const pixels = new Uint8Array(SIDE * SIDE * 4).fill(255), heights = new Float32Array(SIDE * SIDE);
  for (let z = 0; z < SIDE; z++) for (let x = 0; x < SIDE; x++) {
    pixels.set(paint(x, z), (z * SIDE + x) * 4);
    heights[z * SIDE + x] = height(x, z);
  }
  const metadata = { version: 1, width: SIDE, height: SIDE, origin: [-320, 0, -320], stepX: [10, 0, 0], stepZ: [0, 0, 10], heightEncoding: 'float32-le-metres', heightOrder: 'row-z-column-x', surfaceWidth: SIDE, surfaceHeight: SIDE, surfaceOrder: 'row-z-column-x' } as const;
  const terrain = { metadata, heights, surface: new Uint8Array(6) } as unknown as TerrainData;
  return { terrain, ground: groundFromPixels(terrain, pixels, SIDE) };
}

const at = (x: number, z: number): number => z * SIDE + x;
const metres = (value: number): number => value * 1000 / 32766 - 500;

test('paint leads back to materials and biomes', () => {
  const { ground } = guess((x, z) => z < 32 ? tinted(x < 32 ? GRASS : FOREST, TEMPERATE) : x < 32 ? tinted(GRASS, ARID) : SNOW);
  assert.deepEqual([ground.worldSize, ground.heightSide, ground.splatSide, ground.biomeSide, ground.waterSide], [640, SIDE, SIDE, SIDE, SIDE]);
  assert.ok(Math.abs(metres(ground.heights[at(5, 5)]) - 10) < 0.02);
  assert.ok(ground.splat1[at(8, 8) * 4] > 200, 'grass');
  assert.ok(ground.splat1[at(56, 8) * 4 + 1] > 200, 'forest');
  assert.ok(ground.splat1[at(8, 56) * 4] > 200, 'grass of the desert');
  assert.ok(ground.splat0[at(56, 56) * 4 + 1] === 255, 'snow');
  assert.ok(ground.biome[at(8, 8) * 4 + 1] > 200, 'temperate');
  assert.ok(ground.biome[at(8, 56) * 4] > 200, 'arid');
  assert.ok(ground.biome[at(56, 56) * 4 + 3] > 200, 'arctic');
  for (let texel = 0; texel < SIDE * SIDE; texel++) {
    let sum = 0;
    for (let i = 0; i < 4; i++) sum += ground.splat0[texel * 4 + i] + ground.splat1[texel * 4 + i];
    assert.equal(sum, 255);
    assert.ok(ground.biome.subarray(texel * 4, texel * 4 + 4).reduce((a, b) => a + b) <= 255);
  }
  assert.ok(ground.water.every(level => level === NO_WATER));
  assert.deepEqual(ground.paths, []);
});

test('painted roads become gravel, with stones or dirt', () => {
  const { ground } = guess(x => x === 20 ? ROAD : x === 40 ? TRAIL : tinted(GRASS, TEMPERATE));
  assert.deepEqual([...ground.splat1.subarray(at(20, 9) * 4, at(20, 9) * 4 + 4)], [0, 0, 115, 140]);
  assert.equal(ground.splat0[at(40, 9) * 4], 115);
  assert.equal(ground.splat1[at(40, 9) * 4 + 3], 140);
  assert.ok(ground.biome[at(20, 9) * 4 + 1] > 200, 'a road takes the biome beside it');
});

test('painted water gets a level, and goes on under its shore only', () => {
  // The sea on the left, a beach, then land at 20 m with a river 1 m deep.
  const river = (x: number): boolean => x >= 40 && x < 44;
  const { ground } = guess(x => x < 10 ? DEEP : x < 12 ? BEACH : river(x) ? SHALLOW : tinted(GRASS, TEMPERATE), x => x < 10 ? -8 : x < 12 ? 1 : river(x) ? 19 : 20);
  const row = Array.from(ground.water.subarray(at(0, 30), at(SIDE, 30)));
  assert.equal(row[4], 16_383, 'the sea is at zero metres');
  assert.ok(row[41] > ground.heights[at(41, 30)], 'the river is above its bed');
  assert.ok(metres(row[41]) < 20.5);
  assert.equal(row[25], NO_WATER);
  assert.equal(row[60], NO_WATER);
  for (const x of [37, 38, 44, 45]) {
    assert.notEqual(row[x], NO_WATER, `under the shore at ${x}`);
    assert.ok(row[x] < ground.heights[at(x, 30)], `below the land at ${x}`);
  }
  assert.ok(ground.splat0[at(41, 30) * 4 + 2] === 255 && ground.splat0[at(11, 30) * 4 + 2] === 255, 'sand in water and on the beach');
});

test('a terrain keeps its own ground, and a picture that cannot be read is no error', async t => {
  const { terrain } = guess(() => GRASS), own = { ...terrain, ground: unpackGround(groundSample()) };
  assert.equal(await withGround(null), null);
  assert.equal(await withGround(own), own);
  const warn = t.mock.method(console, 'warn', () => undefined);
  assert.equal(await withGround(terrain), terrain);
  assert.equal(warn.mock.callCount(), 1);
});
