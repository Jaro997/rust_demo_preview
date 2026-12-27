import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RefPool } from '../../src/scene/sharedResources.ts';

test('without room for idle values the last release frees at once', () => {
  const freed: string[] = [], pool = new RefPool<string>(value => { freed.push(value); });
  pool.acquire('a', () => 'a');
  pool.acquire('a', () => 'other');
  pool.release('a');
  assert.deepEqual(freed, []);
  pool.release('a');
  assert.deepEqual([freed, pool.size], [['a'], 0]);
});

test('idle values stay until newer ones need the room', () => {
  const freed: string[] = [], rests: string[] = [];
  const pool = new RefPool<string>(value => { freed.push(value); }, { most: 3, size: value => value.length, rest: (value, resting) => { rests.push(`${value} ${resting}`); } });
  for (const key of ['a', 'bb', 'c', 'dddd']) pool.acquire(key, () => key);
  pool.release('a');
  pool.release('bb');
  assert.deepEqual([freed, pool.size], [[], 2]);
  assert.equal(pool.acquire('a', () => 'new'), 'a', 'a new user finds the old value');
  assert.deepEqual(rests, ['a true', 'bb true', 'a false']);
  pool.release('c');
  pool.release('a');
  assert.deepEqual(freed, ['bb'], 'the oldest goes first');
  pool.clearResting(value => value === 'a');
  assert.deepEqual([freed, pool.size], [['bb', 'a'], 1], 'a size that nobody wants any more');
  freed.pop();
  pool.release('dddd');
  assert.deepEqual(freed, ['bb', 'dddd'], 'a value that is too large never stays');
});
