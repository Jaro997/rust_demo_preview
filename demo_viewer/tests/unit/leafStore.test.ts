import assert from 'node:assert/strict';
import test from 'node:test';
import { leafStore } from '../../src/state/leafStore.ts';

test('a small store tells its listeners only about real changes', () => {
  const store = leafStore({ text: '', count: 0 });
  let calls = 0;
  const stop = store.subscribe(() => { calls++; });
  store.set({ text: '' });
  assert.equal(calls, 0);
  const before = store.get();
  store.set({ text: 'a', count: 0 });
  assert.equal(calls, 1);
  assert.notEqual(store.get(), before);
  assert.deepEqual(store.get(), { text: 'a', count: 0 });
  stop();
  store.set({ count: 5 });
  assert.equal(calls, 1);
});
