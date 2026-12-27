import assert from 'node:assert/strict';
import { test } from 'node:test';
import { defaultGraphics, nearestPreset, PRESETS, SHADOW_MAPS } from '../../src/graphics.ts';
import { finishSteps } from '../../src/scene/world/frame.ts';
import { farCover } from '../../src/scene/world/shadows.ts';

test('the nearest preset has the fewest differences', () => {
  assert.equal(nearestPreset(defaultGraphics()), 'high');
  assert.equal(nearestPreset(PRESETS.ultra), 'ultra');
  assert.equal(nearestPreset({ ...PRESETS.ultra, grass: 'off', water: 'low' }), 'ultra');
  assert.equal(nearestPreset({ ...PRESETS.low, shadowQuality: 'high' }), 'low');
});

test('a picture takes only the steps to the window that its settings need', () => {
  const plain = { smooth: false, careful: true, sharpen: 0 };
  assert.deepEqual(finishSteps(plain, 1), ['copy']);
  assert.deepEqual(finishSteps({ ...plain, sharpen: 0.5 }, 1), ['sharpen']);
  assert.deepEqual(finishSteps({ ...plain, smooth: true, sharpen: 0.5 }, 0.75), ['smooth', 'enlarge', 'sharpen']);
  assert.deepEqual(finishSteps({ ...plain, careful: false }, 0.75), ['stretch']);
  assert.deepEqual(finishSteps(plain, 2), ['stretch'], 'a larger picture has no edges to save');
});

test('the coarse shadow map covers the distance and holds the usual one', () => {
  const usual = farCover(564);
  assert.ok(Math.abs(usual.half - 640) < 1e-9 && Math.abs(usual.slack - 56) < 1e-9);
  for (const end of [180, 300, 800]) {
    const { half, slack } = farCover(end);
    assert.ok(half - slack >= end, `${end} m`);
  }
  for (const { side } of Object.values(SHADOW_MAPS)) assert.equal(side % 64, 0);
});
