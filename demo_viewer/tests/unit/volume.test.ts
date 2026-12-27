import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ReplayUI } from '../../src/state/replayUi.ts';
import { getSnapshot, update } from '../../src/state/store.ts';
import { isAudible, volumeWheel } from '../../src/state/volume.ts';

function setup(sound: boolean, volume: number): ReplayUI {
  const ui = new ReplayUI();
  update(s => { s.settings = { ...s.settings, sound, volume }; });
  return ui;
}
const heard = (): [boolean, number] => { const { sound, volume } = getSnapshot().settings; return [sound, volume]; };

test('raising the volume turns the sound on, lowering it does not', () => {
  const ui = setup(false, 40);
  ui.setNumber('volume', 30);
  assert.deepEqual(heard(), [false, 30]);
  ui.setNumber('volume', 35);
  assert.deepEqual(heard(), [true, 35]);
});

test('the speaker switches the sound, and is never on without a volume', () => {
  const ui = setup(true, 80);
  ui.toggleSound();
  assert.deepEqual(heard(), [false, 80]);
  ui.toggleSound();
  assert.deepEqual(heard(), [true, 80]);
  ui.setNumber('volume', 0);
  assert.equal(isAudible(getSnapshot().settings), false);
  ui.toggleSound();
  assert.deepEqual(heard(), [true, 50]);
});

test('one notch of the wheel is 5, also in the small steps of a touchpad', () => {
  const turn = volumeWheel();
  assert.deepEqual([100, -100, -200].map(turn), [-5, 5, 10]);
  assert.deepEqual([-40, -40, -40, 20].map(turn), [0, 0, 5, 0]);
});
