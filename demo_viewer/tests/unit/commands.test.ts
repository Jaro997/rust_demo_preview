import assert from 'node:assert/strict';
import { commandById, commandFor, COMMANDS, keyText, runCommand } from '../../src/state/commands/index.ts';
import { find, type FindSource } from '../../src/state/find.ts';
import type { HandInput } from '../../src/state/hand.ts';
import type { CameraPose } from '../../src/state/jump.ts';
import { ReplayUI } from '../../src/state/replayUi.ts';
import { SETTING_ROWS } from '../../src/state/settingsCatalog/index.ts';
import { searchSettings } from '../../src/state/settingsCatalog/search.ts';
import { clearMessage, slot } from '../../src/state/slot.ts';
import { getSnapshot, update } from '../../src/state/store.ts';
import { test } from 'node:test';

const source: FindSource = { players: [], durationMs: 0, seconds: false, commands: COMMANDS, settings: searchSettings };

test('no key and no name stands twice in the table of commands', () => {
  for (const values of [COMMANDS.flatMap(command => command.codes), COMMANDS.map(command => command.id), COMMANDS.map(command => command.label)]) {
    assert.deepEqual(values.filter((value, index) => values.indexOf(value) !== index), []);
  }
});

test('the search finds each command and each setting by its own label', () => {
  for (const { id, label } of COMMANDS) {
    assert.ok(find(label, source).some(({ results }) => results.some(result => result.kind === 'action' && result.command.id === id)), label);
  }
  for (const { id, label } of SETTING_ROWS) {
    assert.ok(find(label, source).some(({ results }) => results.some(result => result.kind === 'setting' && result.row.id === id)), label);
  }
});

test('words from the console of Rust find the same thing here', () => {
  const words = { noclip: 'free', debugcamera: 'free', spectate: 'eyes', 'demo.pause': 'play' };
  for (const [word, id] of Object.entries(words)) {
    const first = find(word, source)[0]?.results[0];
    assert.equal(first?.kind === 'action' ? first.command.id : null, id, word);
  }
});

test('the camera keys tell the hand what they want', () => {
  const ui = new ReplayUI(), heard: HandInput[] = [];
  ui.hand = input => { heard.push(input); };
  for (const code of ['KeyF', 'KeyV', 'KeyQ', 'KeyE', 'KeyH']) commandFor(code)!.run!(ui, code === 'KeyE');
  assert.deepEqual(heard, [
    { type: 'view', view: 'follow', by: 'key' }, { type: 'view', view: 'eyes', by: 'key' },
    { type: 'neighbour', step: -1, by: 'key', repeat: false }, { type: 'neighbour', step: 1, by: 'key', repeat: true }, { type: 'cleanPicture' },
  ]);
  assert.equal(commandFor('KeyW'), null, 'the page reads the flight keys itself');
  assert.equal(keyText('follow'), 'F');
  assert.equal(keyText('down'), 'C', 'in a browser');
});

const said = (): string | undefined => { const text = slot.get().message?.text; clearMessage(); return text; };

test('X goes through off, names, and names and bodies', () => {
  const ui = new ReplayUI();
  const level = (): [names: boolean, bodies: boolean] => { const { wallNames, view } = getSnapshot().settings; return [wallNames, view.overlayPlayers]; };
  clearMessage();
  assert.deepEqual(level(), [true, false]);
  runCommand(ui, 'walls');
  assert.deepEqual([level(), said()], [[true, true], 'Through walls: names and bodies']);
  runCommand(ui, 'walls');
  assert.deepEqual([level(), said()], [[false, false], 'Through walls: off']);
  runCommand(ui, 'walls');
  assert.deepEqual([level(), said()], [[true, false], 'Through walls: names']);
});

test('U shows where players look, which is off at first', () => {
  const ui = new ReplayUI();
  clearMessage();
  runCommand(ui, 'look-lines');
  assert.deepEqual([getSnapshot().settings.view.lookLines, said()], [true, 'View directions: on']);
  runCommand(ui, 'look-lines');
  assert.deepEqual([getSnapshot().settings.view.lookLines, said()], [false, 'View directions: off']);
});

test('I hides the player info and brings it back, and in the clean picture it is another switch', () => {
  const ui = new ReplayUI();
  clearMessage();
  runCommand(ui, 'info');
  assert.deepEqual([getSnapshot().settings.infoHidden, said()], [true, 'Player info hidden. Press I to show it.']);
  runCommand(ui, 'info');
  assert.deepEqual([getSnapshot().settings.infoHidden, said()], [false, 'Player info shown']);
  update(s => { s.uiHidden = true; });
  runCommand(ui, 'info');
  assert.deepEqual([getSnapshot().settings.infoHidden, getSnapshot().cleanInfo, said()], [false, true, undefined]);
  runCommand(ui, 'sound');
  assert.deepEqual([getSnapshot().settings.sound, said()], [false, undefined], 'the clean picture shows no message');
});

test('the way to the explosions leaves the player and takes the mouse, and without any it does nothing', () => {
  const ui = new ReplayUI(), done: unknown[] = [];
  const pose = { position: [1, 2, 3], direction: [0, 0, 1] } as const;
  ui.jump = target => { done.push(target); };
  ui.hand = input => { done.push(input); };
  ui.overlook = point => { done.push(point); return pose as unknown as CameraPose; };
  const { ready } = commandById('explosions')!;
  assert.equal(ready!(ui), false);
  runCommand(ui, 'explosions');
  assert.deepEqual(done, []);
  ui.explosions = () => [7, 8, 9];
  assert.equal(ready!(ui), true);
  runCommand(ui, 'explosions');
  // First the jump, so that Backspace knows the view before it.
  assert.deepEqual(done, [[7, 8, 9], { pose }, { type: 'fly' }]);
});
