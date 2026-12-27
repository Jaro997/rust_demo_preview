import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { DistanceMemory, storedDistance } from '../../src/state/followDistance.ts';

const usual = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
const stored = new Map<string, string>();
beforeEach(() => {
  stored.clear();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => { stored.set(key, value); } } });
});
afterEach(() => { if (usual) Object.defineProperty(globalThis, 'localStorage', usual); else delete (globalThis as { localStorage?: unknown }).localStorage; });

test('the follow distance is stored once the wheel has rested for half a second', () => {
  const memory = new DistanceMemory(4);
  memory.watch(4, 0);
  memory.watch(4, 5000);
  assert.equal(storedDistance(), null, 'nobody changed it');
  memory.watch(4.8, 5100);
  memory.watch(5.76, 5400);
  memory.watch(5.76, 5800);
  assert.equal(storedDistance(), null);
  memory.watch(5.76, 5900);
  assert.equal(storedDistance(), 5.76);
});

test('a damaged value counts as none', () => {
  stored.set('rust-demo-preview.follow-distance', 'far');
  assert.equal(storedDistance(), null);
});
