import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { EntityState } from '../../src/replay/types.ts';
import type { AimState } from '../../src/state/aim.ts';
import { aimText } from '../../src/state/aimText.ts';
import { initialUiState, type UiState } from '../../src/state/store.ts';

const row = (flags: number): EntityState => ({ entity: '1:0', components: {
  network: { prefabId: null, group: null }, player: { steamId: '7', name: 'outcast' }, flags: { entity: 0, player: flags }, heldItem: { itemUid: '5' },
  inventory: { main: null, wear: null, belt: { uid: '1', slots: 6, items: [{ uid: '5', itemId: 1, slot: 0, amount: 1, skinId: null, shortname: 'rocket.launcher', displayName: 'Rocket Launcher' }] } },
} }) as unknown as EntityState;
const page = (flags = 256): UiState => ({ ...initialUiState(), active: new Map([['7', row(flags)]]) });
const at = (change: Partial<AimState> = {}): AimState => ({ steamId: '7', named: true, at: null, rested: true, sighted: false, ...change });

test('below the crosshair stands what a player holds, and the state when there is one', () => {
  assert.deepEqual(aimText(page(), at()), { name: null, item: 'Rocket Launcher', state: null });
  assert.deepEqual(aimText(page(256 | 64), at()), { name: null, item: 'Rocket Launcher', state: 'downed' });
  assert.deepEqual(aimText(page(), at({ named: false })), { name: 'outcast', item: 'Rocket Launcher', state: null });
});

test('beside the pointer the words are the same as at the crosshair', () => {
  const pointer = { x: 1, y: 2 };
  assert.deepEqual(aimText(page(), at({ at: pointer })), aimText(page(), at()));
  assert.equal(aimText(page(), at({ at: pointer, named: false }))?.name, 'outcast');
});

test('nothing stands there for a player that one only passes, in the clean picture, or with hidden info', () => {
  assert.equal(aimText(page(), at({ rested: false })), null);
  assert.equal(aimText(page(), at({ steamId: null })), null);
  assert.equal(aimText({ ...page(), uiHidden: true }, at()), null);
  const s = page();
  assert.equal(aimText({ ...s, settings: { ...s.settings, infoHidden: true } }, at()), null);
});
