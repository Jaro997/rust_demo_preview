// The loading card stays until there is something to look at.

import assert from 'node:assert/strict';
import test from 'node:test';
import { ReplayUI } from '../../src/state/replayUi.ts';
import { clearMessage, say, slot } from '../../src/state/slot.ts';
import { getSnapshot } from '../../src/state/store.ts';
import type { EntityState, Manifest, Snapshot } from '../../src/replay/types.ts';

const RECORDER = '76561190000000001';
const manifest = { demo: { name: 'demo', recorderId: RECORDER }, durationMs: 60_000 } as unknown as Manifest;
const him: EntityState = { entity: '1:0', components: { network: { prefabId: null, group: null }, player: { steamId: RECORDER, name: 'Alice' } } };
const at = (tMs: number, entities: EntityState[] = [him]): Snapshot => ({ tMs, afterSeq: 0, entities, chat: [], endpoints: [], activity: [], signals: [] });

function open(): ReplayUI {
  const ui = new ReplayUI();
  ui.reset();
  ui.setManifest(manifest);
  return ui;
}

test('the first picture is the one with the recorder and the ground', () => {
  const ui = open();
  let ground = true;
  ui.awaitsGround = () => ground;
  ui.show(at(0, []), 60_000);
  ui.show(at(100), 60_000);
  assert.equal(getSnapshot().pictured, false, 'no ground yet');
  ground = false;
  ui.show(at(200), 60_000);
  assert.equal(getSnapshot().pictured, true);
  ui.dispose();
});

test('a recorder who is not there costs 2 s at most', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const ui = open();
  ui.show(at(0, []), 60_000);
  t.mock.timers.tick(1999);
  assert.equal(getSnapshot().pictured, false);
  t.mock.timers.tick(1);
  assert.equal(getSnapshot().pictured, true);
  ui.dispose();
});

test('an answer does not push an error away, and the way out of the clean picture always shows', () => {
  clearMessage();
  say('one', 'error');
  say('two');
  assert.equal(slot.get().message?.text, 'one');
  say('three', 'clean');
  assert.equal(slot.get().message?.text, 'three');
  say('four', 'error');
  assert.equal(slot.get().message?.text, 'four');
  clearMessage();
});
