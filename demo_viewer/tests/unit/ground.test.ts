import assert from 'node:assert/strict';
import { test } from 'node:test';
import { groundBuffers, unpackGround } from '../../src/replay/ground.ts';
import { type GroundData, NO_WATER } from '../../src/replay/groundTypes.ts';
import { groundSample } from './groundSample.ts';

const damaged = (at: number, ...values: number[]): Uint8Array => {
  const bytes = groundSample();
  bytes.set(values, at);
  return bytes;
};

test('the sample of the Rust writer decodes', () => {
  const ground = unpackGround(groundSample());
  assert.equal(ground.worldSize, 8);
  assert.equal(ground.heightScale, 1000 / 32766);
  assert.equal(ground.heightOffset, -500);
  assert.deepEqual([ground.heightSide, ground.splatSide, ground.biomeSide, ground.waterSide], [2, 1, 1, 2]);
  assert.deepEqual([...ground.heights], [0, 16_384, 16_000, 20_000]);
  assert.deepEqual([[...ground.splat0], [...ground.splat1]], [[0, 0, 0, 0], [255, 0, 0, 0]], 'grass');
  assert.deepEqual([...ground.biome], [0, 255, 0, 0], 'temperate');
  assert.equal(ground.water[0], 16_383, 'the sea is at zero metres');
  assert.deepEqual(ground.paths, [{ kind: 'road', width: 4, tier: 1, loop: false, nodes: new Float32Array([-4, 0, -4, 4, 1, 4]) }]);
});

/** Pack a ground part as the Rust writer does. */
function pack(ground: GroundData): Uint8Array {
  const differences = (values: Int16Array, side: number): number[] => {
    const stored = Array.from(values, (value, cell) => {
      const left = cell % side ? values[cell - 1] : 0, up = cell >= side ? values[cell - side] : 0, corner = cell % side && cell >= side ? values[cell - side - 1] : 0;
      const difference = value - left - up + corner << 16 >> 16;
      return (difference << 1 ^ difference >> 15) & 0xffff;
    });
    return [...stored.map(value => value & 255), ...stored.map(value => value >> 8)];
  };
  const { splat0, splat1, biome } = ground, planes: number[] = [];
  for (const image of [splat0, splat1]) for (const channel of [0, 2]) {
    for (let at = channel; at < image.length; at += 4) planes.push(image[at] / 17 | image[at + 1] / 17 << 4);
  }
  for (let channel = 0; channel < 4; channel++) for (let at = channel; at < biome.length; at += 4) planes.push(biome[at]);
  const nodes = ground.paths.flatMap(path => [...path.nodes]);
  const head = new DataView(new ArrayBuffer(56)), tail = new DataView(new ArrayBuffer(ground.paths.length * 12 + nodes.length * 4));
  [0x47504452, 1, ground.worldSize, ground.heightSide, ground.splatSide, ground.biomeSide, ground.waterSide, ground.paths.length, nodes.length / 3].forEach((value, i) => head.setUint32(i * 4, value, true));
  head.setFloat64(40, ground.heightScale, true);
  head.setFloat64(48, ground.heightOffset, true);
  ground.paths.forEach((path, i) => {
    tail.setUint8(i * 12, ['road', 'rail', 'river', 'powerline'].indexOf(path.kind));
    tail.setUint8(i * 12 + 1, path.tier);
    tail.setUint8(i * 12 + 2, Number(path.loop));
    tail.setFloat32(i * 12 + 4, path.width, true);
    tail.setUint32(i * 12 + 8, path.nodes.length / 3, true);
  });
  nodes.forEach((value, i) => tail.setFloat32(ground.paths.length * 12 + i * 4, value, true));
  return new Uint8Array([...new Uint8Array(head.buffer), ...differences(ground.heights, ground.heightSide), ...planes, ...differences(ground.water, ground.waterSide), ...new Uint8Array(tail.buffer)]);
}

function big(): GroundData {
  let seed = 5;
  const random = (limit: number): number => {
    seed = seed * 48_271 % 2_147_483_647;
    return seed % limit;
  };
  const grid = (side: number): Int16Array => Int16Array.from({ length: side * side }, () => random(3) ? random(65_536) - 32_768 : NO_WATER);
  const splat = new Uint8Array(6 * 6 * 8);
  for (let texel = 0; texel < 36; texel++) for (let part = 0; part < 15; part++) splat[random(8) + texel * 8] += 17;
  const image = (from: number): Uint8Array => splat.filter((_, i) => (i & 7) >> 2 === from);
  return {
    worldSize: 4500, heightScale: 1000 / 32766, heightOffset: -500,
    heightSide: 7, heights: grid(7), splatSide: 6, splat0: image(0), splat1: image(1),
    biomeSide: 3, biome: Uint8Array.from({ length: 36 }, () => random(64)), waterSide: 5, water: grid(5),
    paths: [
      { kind: 'river', width: 30, tier: 0, loop: false, nodes: new Float32Array([1, 2, 3, 4, 5, 6]) },
      { kind: 'rail', width: 6.5, tier: 2, loop: true, nodes: new Float32Array(12).fill(-7.25) },
      { kind: 'powerline', width: 0, tier: 0, loop: false, nodes: new Float32Array(9) },
    ],
  };
}

test('extreme numbers and all kinds of paths come back', () => {
  const ground = big(), packed = pack(ground);
  assert.deepEqual(unpackGround(packed), ground);
  // A part that is a piece of a larger file does not start at zero.
  const shifted = new Uint8Array(packed.length + 3);
  shifted.set(packed, 3);
  assert.deepEqual(unpackGround(shifted.subarray(3)), ground);
});

test('the buffers of a ground part are complete and each is there once', () => {
  for (const ground of [unpackGround(pack(big())), unpackGround(pack({ ...big(), paths: [] }))]) {
    const buffers = groundBuffers(ground);
    assert.equal(new Set(buffers).size, buffers.length);
    const copy = structuredClone(ground), moved = structuredClone(ground, { transfer: buffers });
    assert.deepEqual(moved, copy);
    assert.ok([ground.heights, ground.splat0, ground.splat1, ground.biome, ground.water, ...ground.paths.map(path => path.nodes)].every(part => part.length === 0));
  }
});

test('a damaged ground part is an error', () => {
  const good = groundSample(), paths = good.length - 36;
  for (const [at, value, message] of [
    [0, 0, /not a ground part/], [4, 2, /unknown version/], [11, 255, /size/], [8, 0, /size/], [12, 1, /size/], [13, 9, /size/], [16, 0, /size/], [17, 9, /size/],
    [22, 1, /size/], [25, 255, /size/], [30, 255, /size/], [35, 255, /size/], [24, 3, /length/], [28, 2, /length/], [32, 1, /length/],
    [47, 0x7f, /scale/], [47, 0xbf, /scale/], [55, 0xff, /scale/], [64, 1, /weights/], [68, 1, /weights/],
    [paths, 4, /path/], [paths + 2, 2, /path/], [paths + 3, 1, /path/], [paths + 7, 0xc0, /path/], [paths + 8, 1, /path/], [paths + 8, 3, /path/],
  ] as const) assert.throws(() => unpackGround(damaged(at, value)), message, `byte ${at}`);
  assert.throws(() => unpackGround(damaged(good.length - 4, 0, 0, 0x80, 0x7f)), /not a number/);
  for (const length of [0, 3, 55, 56, good.length - 1]) assert.throws(() => unpackGround(good.subarray(0, length)), `${length} bytes`);
  assert.throws(() => unpackGround(new Uint8Array([...good, 0])), /length/);
  // Sides that would need gigabytes fail before anything is allocated.
  assert.throws(() => unpackGround(damaged(12, 0xff, 0xff, 0xff, 0xff)), /size/);
});
