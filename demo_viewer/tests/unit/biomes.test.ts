import assert from 'node:assert/strict';
import { test } from 'node:test';
import { biomeBlend, strongestBiome } from '../../src/scene/world/biomes.ts';

test('the strongest biome counts, and a jungle looks like the usual one', () => {
  // Two by two texels: arid and arctic below, a mix and a jungle above.
  const at = strongestBiome({
    worldSize: 100, biomeSide: 2,
    biome: Uint8Array.from([255, 0, 0, 0, 0, 0, 0, 255, 60, 50, 100, 45, 0, 0, 40, 0]),
  });
  // The x axis of the renderer points the other way.
  assert.equal(at(25, -25), 0);
  assert.equal(at(-25, -25), 3);
  assert.equal(at(25, 25), 2);
  assert.equal(at(-25, 25), 1);
  assert.equal(at(1000, -1000), 0, 'beyond the map the border counts');
});

test('the two strongest biomes blend evenly', () => {
  const at = biomeBlend({
    worldSize: 100, biomeSide: 2,
    biome: Uint8Array.from([255, 0, 0, 0, 0, 0, 0, 255, 0, 255, 0, 0, 0, 0, 0, 0]),
  });
  const pure = (x: number, z: number): number => { const [first, , share] = at(x, z); assert.equal(share, 0); return first; };
  assert.deepEqual([pure(25, -25), pure(-25, -25), pure(25, 25), pure(-25, 25)], [1, 3, 0, 4]);
  assert.equal(pure(-1000, -1000), 3, 'beyond the map the border counts');
  assert.deepEqual(at(0, -25), [1, 3, 0.5]);
  // Each step changes the share of each biome a little, whatever their order.
  const weights = (x: number, z: number): number[] => { const [first, second, share] = at(x, z), all = [0, 0, 0, 0, 0]; all[first]! += 1 - share; all[second]! += share; return all; };
  for (let x = -30; x < 30; x += 0.1) for (const z of [-20, -7, 3, 11]) {
    const here = weights(x, z), next = weights(x + 0.1, z);
    here.forEach((value, k) => assert.ok(Math.abs(value - next[k]!) < 0.03, `${x} ${z}: ${here.join()} and ${next.join()}`));
  }
});
