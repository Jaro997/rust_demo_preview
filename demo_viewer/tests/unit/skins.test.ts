import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isSkin, parseSkin, skinLooks, skinnedModel, splitSkin, type Skin } from '../../src/scene/skins.ts';
import type { Look } from '../../src/scene/localFiles.ts';

const DOOR = 'a'.repeat(32), FRAME = 'b'.repeat(32), GLASS = 'c'.repeat(32);
const look = { name: 'painted' } as Look;
const skin: Skin = { item: 'door', paints: [{ material: DOOR, look }, { material: GLASS, look: null }] };
const file = (value: unknown): Uint8Array => new TextEncoder().encode(JSON.stringify(value));

test('a model key carries its skin', () => {
  const key = skinnedModel('assets/a b.glb', '3706950777');
  assert.notEqual(key, 'assets/a b.glb');
  assert.deepEqual(splitSkin(key), { model: 'assets/a b.glb', skinId: '3706950777' });
  assert.deepEqual(splitSkin('assets/a b.glb'), { model: 'assets/a b.glb' });
  for (const id of ['0', '', '-1', '1/2', '9'.repeat(21)]) {
    assert.equal(isSkin(id), false, id);
    assert.equal(skinnedModel('x', id), 'x', id);
  }
});

test('a skin changes only the materials that it names', () => {
  assert.deepEqual(skinLooks(skin, [FRAME, DOOR, GLASS, '']), [undefined, look, null, undefined]);
});

test('an odd description of a skin is refused', () => {
  assert.deepEqual(parseSkin(file(skin)), skin);
  for (const value of [{}, { item: 'door' }, { item: 'door', paints: [{ material: '../x', look }] }]) assert.throws(() => parseSkin(file(value)));
});
