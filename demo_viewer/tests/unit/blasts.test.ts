import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Blasts, isBlast } from '../../src/scene/blasts.ts';
import type { EffectEvent, Vec3 } from '../../src/replay/types.ts';

const C4 = 'assets/prefabs/tools/c4/effects/c4_explosion.prefab';
const effect = (tMs: number, position: Vec3 | null, prefab: string | null = C4): EffectEvent => ({ tMs, position, prefab }) as EffectEvent;

test('only what players raid with counts, as in the launcher', () => {
  for (const name of ['prefabs/weapons/rocketlauncher/effects/rocket_explosion_hv', 'prefabs/weapons/satchelcharge/effects/satchel-charge-explosion', 'content/vehicles/mlrs/effects/pfx_mlrs_rocket_explosion_ground']) {
    assert.equal(isBlast(`assets/${name}.prefab`), true, name);
  }
  for (const name of ['prefabs/tools/c4/effects/c4_stick', 'prefabs/npc/patrol helicopter/effects/rocket_explosion', 'content/vehicles/minicopter/effects/mincopter_explosion', 'prefabs/weapons/f1 grenade/effects/f1grenade_explosion']) {
    assert.equal(isBlast(`assets/${name}.prefab`), false, name);
  }
});

test('the middle is that of the most explosions beside each other, and not between two raids', () => {
  const blasts = new Blasts();
  assert.equal(blasts.middle, null);
  const raid: Vec3[] = [[10, 5, -20], [12, 6, -22], [30, 7, -21]], other: Vec3[] = [[900, 0, 900], [901, 0, 900]];
  blasts.add([...other, ...raid, ...other.slice(1)].map((place, i) => effect(i, place)), 100, true);
  assert.deepEqual(blasts.middle, [901, 0, 900], 'of two equal raids the newest');
  blasts.add([effect(200, [11, 5, -23])], 200);
  assert.deepEqual(blasts.middle, [12, 6, -21]);
});

test('only the last 15 s count, and nothing from before a jump in time', () => {
  const blasts = new Blasts();
  blasts.add([effect(1000, [500, 0, 500]), effect(9000, null), effect(9100, [0, 0, 0], null)], 10_000, true);
  assert.deepEqual(blasts.middle, [500, 0, 500], 'without a place or a name an effect does not count');
  blasts.add([], 15_999);
  assert.notEqual(blasts.middle, null);
  blasts.add([], 16_000);
  assert.equal(blasts.middle, null);
  blasts.add([effect(16_100, [900, 90, 900])], 16_200);
  blasts.add([], 5000, true);
  assert.equal(blasts.middle, null, 'the replay stands at another time');
});
