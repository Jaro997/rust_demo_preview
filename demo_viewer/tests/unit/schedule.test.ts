import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Schedule } from '../../src/scene/world/schedule.ts';

test('things come when their way is reached, and once', () => {
  const schedule = new Schedule<string>();
  schedule.add('near', 1.5);
  schedule.add('far', 900);
  schedule.add('never', Infinity);
  assert.deepEqual(schedule.due(0.9), []);
  assert.deepEqual(schedule.due(1.6), ['near']);
  schedule.add('near', 2.6);
  assert.deepEqual(schedule.due(5000), ['near', 'far'], 'a jump of the camera reaches all on its way');
  assert.deepEqual(schedule.due(9000), []);
  schedule.add('gone', 9500);
  schedule.clear();
  assert.deepEqual(schedule.due(1e4), []);
});
