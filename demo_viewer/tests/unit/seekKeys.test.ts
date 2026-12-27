import assert from 'node:assert/strict';
import { test } from 'node:test';
import { commandFor, COMMANDS, keyText } from '../../src/state/commands/index.ts';
import type { ReplayUI } from '../../src/state/replayUi.ts';
import { isEditingTarget } from '../../src/state/shortcuts.ts';

/** A viewer that writes down what the keys want. */
function target(): { ui: ReplayUI; calls: string[] } {
  const calls: string[] = [];
  const log = (name: string) => (...values: unknown[]): void => { calls.push([name, ...values].join(' ')); };
  const time = Object.fromEntries(['togglePlay', 'skip', 'step', 'toStart', 'toEnd', 'faster', 'slower', 'replaySlowly'].map(name => [name, log(name)]));
  return { ui: { time, back: log('back') } as unknown as ReplayUI, calls };
}

test('each time key does one thing', () => {
  const { ui, calls } = target();
  for (const code of ['Space', 'ArrowLeft', 'ArrowRight', 'KeyJ', 'KeyL', 'Comma', 'Period', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'KeyR', 'Backspace']) commandFor(code)!.run!(ui, false);
  assert.deepEqual(calls, [
    'togglePlay', 'skip -5000 false', 'skip 5000 false', 'skip -10000 false', 'skip 10000 false', 'step -1 false', 'step 1 false',
    'faster', 'slower', 'toStart', 'toEnd', 'replaySlowly', 'back',
  ]);
});

test('only the keys that go through the time repeat while they are held', () => {
  const { ui, calls } = target();
  for (const command of COMMANDS) if (command.group === 'time' && command.repeats) command.run!(ui, true);
  assert.deepEqual(calls, ['skip -5000 true', 'skip 5000 true', 'skip -10000 true', 'skip 10000 true', 'step -1 true', 'step 1 true']);
});

test('the texts of the keys come from the commands', () => {
  assert.deepEqual(['play', 'step-back', 'step-forward', 'faster', 'slow-replay', 'jump-back', 'export-chat'].map(keyText), ['Space', ',', '.', '↑', 'R', 'Backspace', '']);
});

test('only text fields take letters', () => {
  class HTMLElement { isContentEditable = false; }
  class HTMLInputElement extends HTMLElement { type: string; constructor(type: string) { super(); this.type = type; } }
  class HTMLTextAreaElement extends HTMLElement {}
  const before = { HTMLElement: globalThis.HTMLElement, HTMLInputElement: globalThis.HTMLInputElement, HTMLTextAreaElement: globalThis.HTMLTextAreaElement };
  Object.assign(globalThis, { HTMLElement, HTMLInputElement, HTMLTextAreaElement });
  try {
    for (const type of ['text', 'search']) assert.equal(isEditingTarget(new HTMLInputElement(type)), true);
    for (const type of ['checkbox', 'range', 'button']) assert.equal(isEditingTarget(new HTMLInputElement(type)), false);
    assert.equal(isEditingTarget(new HTMLElement()), false);
  } finally { Object.assign(globalThis, before); }
});

test('the editing target check has no DOM and accepts any value', () => {
  assert.equal(isEditingTarget(null), false);
  assert.equal(isEditingTarget({}), false);
});
