import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import type { AssetCatalog } from '../../src/scene/assets.ts';
import { Footprints } from '../../src/scene/world/grassMask.ts';
import { Vegetation, growthShare } from '../../src/scene/world/vegetation.ts';
import type { Placement } from '../../src/scene/decorObjects.ts';
import type { EntityState, Vec3 } from '../../src/replay/types.ts';

const SEED = 1777298277;
const ORE = 1, BUSH = 2, CHAIR = 3;
const prefab = (path: string): AssetCatalog['prefabs'][string] => ({ name: path, path, category: 'excluded' }) as AssetCatalog['prefabs'][string];
const catalog = {
  prefabs: {
    [ORE]: prefab('assets/bundled/prefabs/autospawn/resource/ores_snow/stone-ore.prefab'),
    [BUSH]: prefab('assets/bundled/prefabs/autospawn/resource/v3_bushes_arctic/bush_willow_snow_a.prefab'),
    [CHAIR]: prefab('assets/prefabs/deployable/chair/chair.prefab'),
  },
} as unknown as AssetCatalog;

const row = (entity: string, prefabId: number, position: Vec3): EntityState =>
  ({ entity, components: { network: { prefabId }, transform: { position, rotation: [0, 0, 0] } } }) as unknown as EntityState;

/** The scenery with the keys that it shows, and how often it was changed. */
function stage(): { plants: Vegetation; shown: Map<string, Placement>; changes: () => number } {
  const shown = new Map<string, Placement>();
  let count = 0;
  const plants = new Vegetation(catalog, {
    add: (key, placement) => { count++; shown.set(key, placement); },
    remove: key => { count++; assert.ok(shown.delete(key), `${key} was not shown`); },
  }, SEED);
  return { plants, shown, changes: () => count };
}

/** A foundation at a place of the renderer, whose x axis is mirrored. */
const at = (x: number, z: number): THREE.Matrix4 => new THREE.Matrix4().setPosition(-x, 0, z);
const names = (shown: ReadonlyMap<string, unknown>): string[] => [...shown.keys()].map(key => key.slice('entity '.length)).sort();

test('an ore or a plant goes when the recording removes it', () => {
  const { plants, shown } = stage();
  plants.setSnapshot([row('ore', ORE, [10, 0, 5]), row('bush', BUSH, [20, 0, 5]), row('chair', CHAIR, [30, 0, 5])]);
  assert.deepEqual(names(shown), ['bush', 'ore']);
  // A mined ore.
  plants.applyDelta({ changed: [], removed: ['ore'] });
  assert.deepEqual(names(shown), ['bush']);
  plants.applyDelta({ changed: [row('ore2', ORE, [12, 0, 5])], removed: [] });
  assert.deepEqual(names(shown), ['bush', 'ore2']);
  // A jump to a time without them, and back.
  plants.setSnapshot([]);
  assert.deepEqual(names(shown), []);
  plants.setSnapshot([row('ore', ORE, [10, 0, 5])]);
  assert.deepEqual(names(shown), ['ore']);
});

test('a plant has the size that the game has worked out', () => {
  // Trees of a recording, whose list of trees has the scale: 0.75 to 1.25, and 0.45 to 0.6.
  const { plants, shown } = stage();
  const trees: readonly (readonly [Vec3, number, number, number])[] = [
    [[1423.92041015625, 24.91619873046875, 442.3294677734375], 0.75, 1.25, 0.8297303915023804],
    [[1422.457763671875, 24.9654541015625, 442.416259765625], 0.45, 0.6, 0.47404351830482483],
    [[1467.1513671875, 29.6343994140625, 452.9736633300781], 0.75, 1.25, 1.1933088302612305],
  ];
  for (const [place, least, most, scale] of trees) assert.ok(Math.abs(least + (most - least) * growthShare(place, SEED) - scale) < 1e-6);

  plants.setSnapshot([row('ore', ORE, trees[0][0])]);
  assert.equal(shown.get('entity ore')?.spawned?.share, growthShare(trees[0][0], SEED));
  plants.setSeed(5);
  assert.equal(shown.get('entity ore')?.spawned?.share, growthShare(trees[0][0], 5));
});

test('an ore gets smaller when players mine it', () => {
  const { plants, shown } = stage();
  const mined = (stage: number): EntityState => {
    const ore = row('ore', ORE, [10, 0, 5]);
    return { ...ore, components: { ...ore.components, resource: { stage, health: 100 } } };
  };
  plants.setSnapshot([mined(0)]);
  assert.equal(shown.get('entity ore')?.spawned?.stage, 0);
  plants.applyDelta({ changed: [mined(2)], removed: [] });
  assert.equal(shown.get('entity ore')?.spawned?.stage, 2);
});

test('nothing grows in a base, and it comes back when the base is gone', () => {
  const { plants, shown, changes } = stage();
  const bases = new Footprints(), early = new Footprints();
  bases.put('a', 'foundation', at(10, 5));
  plants.keepClear([bases, early]);
  plants.setSnapshot([
    row('inside', ORE, [10.5, 0, 5.5]),
    row('in the wall', BUSH, [12.2, 0, 5]),
    row('beside', BUSH, [13, 0, 5]),
    row('mirrored', ORE, [-10, 0, 5]),
  ]);
  assert.deepEqual(names(shown), ['beside', 'mirrored']);

  // Somebody builds over an ore that shows already.
  early.put('b', 'foundation.triangle', at(-10, 4.5));
  plants.keepClear([bases, early]);
  assert.deepEqual(names(shown), ['beside']);

  // Nothing is done while no foundation changes.
  const before = changes();
  plants.keepClear([bases, early]);
  assert.equal(changes(), before);

  // An ore that the recording removes in the meantime does not come back.
  plants.applyDelta({ changed: [], removed: ['inside'] });
  bases.remove('a');
  early.clear();
  plants.keepClear([bases, early]);
  assert.deepEqual(names(shown), ['beside', 'in the wall', 'mirrored']);
});

test('footprints find what stands on them, also after a move', () => {
  const bases = new Footprints();
  // Across the borders of the cells, on both sides of zero.
  for (const x of [-4.1, -0.1, 0.1, 3.9]) {
    bases.put('a', 'foundation', at(x, x));
    assert.ok(bases.covers(-x + 2.4, x, 1));
    assert.ok(bases.covers(-x, x - 2.4, 1));
    assert.ok(!bases.covers(-x + 2.6, x, 1));
    bases.put('a', 'foundation.triangle', at(x, x));
    assert.ok(bases.covers(-x, x + 3.5, 1), 'the far corner of the triangle');
    assert.ok(!bases.covers(-x, x - 1.1, 1));
  }
  bases.put('a', 'foundation', at(100, 100));
  assert.ok(!bases.covers(-3.9, 3.9, 1));
  bases.remove('a');
  assert.ok(!bases.covers(-100, 100, 1));
});
