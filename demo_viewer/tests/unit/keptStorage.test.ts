import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { readKept, writeKept } from '../../src/state/keptStorage.ts';

const KEY = 'rust-demo-preview.viewer.2';
const page = globalThis as unknown as { ipc?: { postMessage(message: string): void }; localStorage?: unknown };
const before = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
const stored = new Map<string, string>();

beforeEach(() => {
  stored.clear();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, text: string) => stored.set(key, text) },
  });
});
afterEach(() => {
  delete page.ipc;
  globalThis.__kept = undefined;
  if (before) Object.defineProperty(globalThis, 'localStorage', before);
  else delete page.localStorage;
});

test('the newer of both copies wins', () => {
  const text = (savedAt?: number): string => JSON.stringify({ savedAt });
  assert.equal(readKept(KEY), null);
  globalThis.__kept = { [KEY]: text(20) };
  assert.equal(readKept(KEY), text(20), 'a page with another port has nothing');
  stored.set(KEY, text(10));
  assert.equal(readKept(KEY), text(20));
  stored.set(KEY, text(30));
  assert.equal(readKept(KEY), text(30));
  stored.set(KEY, text());
  assert.equal(readKept(KEY), text(20), 'no time counts as the oldest');
  stored.set(KEY, '{');
  assert.equal(readKept(KEY), text(20), 'a damaged text');
});

test('a value goes to the page storage and to the launcher', () => {
  writeKept(KEY, '{"savedAt":1}');
  assert.equal(stored.get(KEY), '{"savedAt":1}');
  const asked: string[] = [];
  page.ipc = { postMessage: message => { asked.push(message); } };
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, get: () => { throw new Error('blocked'); } });
  writeKept(KEY, '{"savedAt":2}');
  assert.deepEqual(asked, [`keep:${KEY}:{"savedAt":2}`]);
  assert.equal(readKept(KEY), null);
});
