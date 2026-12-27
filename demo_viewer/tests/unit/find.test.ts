import assert from 'node:assert/strict';
import test from 'node:test';
import type { Command } from '../../src/state/commands/index.ts';
import { TIME_COMMANDS } from '../../src/state/commands/time.ts';
import { WINDOW_COMMANDS } from '../../src/state/commands/window.ts';
import { find, type FindResult, type FindSource } from '../../src/state/find.ts';
import { defaultSettings } from '../../src/state/settings.ts';
import type { SettingRow } from '../../src/state/settingsCatalog/index.ts';

const BIRCH = '76561198000000001', OUTCAST = '76561198000000002';

const setting = (id: string, label: string, words: string, help = ''): SettingRow => ({
  id, tab: 'view', label, help, words, control: { kind: 'switch' }, stores: [],
  get: () => true, set: () => defaultSettings(), base: () => null,
});
const SETTINGS = [
  setting('fov', 'Field of view', 'fov zoom graphics.fov'),
  setting('sensitivity', 'Mouse sensitivity', 'input.sensitivity speed'),
  setting('maxFps', 'Max FPS', 'vsync limit'),
  setting('volume', 'Volume', 'audio.master loud mute', 'The speaker in the play bar mutes too.'),
];
const action = (id: string, label: string, words = ''): Command => ({ id, label, codes: [], words, group: 'time', run: () => undefined });
const ACTIONS = [action('sound', 'Sound on, off', 'mute'), ...TIME_COMMANDS, ...WINDOW_COMMANDS];

const source: FindSource = {
  players: [
    { steamId: OUTCAST, name: 'outcast', npc: false },
    { steamId: BIRCH, name: 'BIRCH', npc: false },
    { steamId: '5391', name: 'Barrel guard', npc: true },
  ],
  durationMs: 1_800_000,
  seconds: false,
  commands: ACTIONS,
  // Like the real search: the label, the help, or a word.
  settings: query => SETTINGS.filter(row => `${row.label} ${row.help} ${row.words}`.toLowerCase().includes(query)),
};

const label = (result: FindResult | undefined): string | undefined => {
  switch (result?.kind) {
    case 'player': return result.player.name;
    case 'setting': return result.row.label;
    case 'action': return result.command.label;
    default: return result?.label;
  }
};
const first = (query: string): string | undefined => label(find(query, source)[0]?.results[0]);

test('a name finds the player, also by a part of it', () => {
  assert.equal(first('bir'), 'BIRCH');
  assert.equal(first('CAST'), 'outcast');
});

test('a Steam ID or a profile link finds that player', () => {
  assert.equal(first(BIRCH), 'BIRCH');
  assert.equal(first(`https://steamcommunity.com/profiles/${OUTCAST}/`), 'outcast');
});

test('a time and a position lead to that place', () => {
  assert.equal(first('17:50'), 'Go to 17:50');
  assert.equal(first('1070s'), 'Go to 17:50');
  assert.equal(first('1070'), 'Go to 17:50');
  assert.deepEqual(find('-1204 12 880', source)[0]?.results[0], { kind: 'place', position: [-1204, 12, 880], label: 'Go to this position' });
  assert.deepEqual(find('45:00', source), [], 'the demo is shorter');
});

test('a setting is found by its label and its other words', () => {
  assert.equal(first('sens'), 'Mouse sensitivity');
  assert.equal(first('fov'), 'Field of view');
  assert.equal(first('vsync'), 'Max FPS');
  assert.equal(first('audio.master'), 'Volume');
});

test('an action is found by its label, its other words, and its key', () => {
  assert.equal(first('mute'), 'Sound on, off');
  assert.equal(first('slow'), 'Slower');
  assert.equal(first('replay'), 'Last 5 s slowly');
  assert.equal(first('f1'), 'All keys and search');
  assert.equal(first('tab'), 'Mouse pointer, players');
  for (const name of ['Export chat', 'Export deaths and who left', 'Copy position', 'Open a file']) assert.equal(first(name), name);
});

test('at most eight results, and no group takes all places', () => {
  const players = Array.from({ length: 30 }, (_, index) => ({ steamId: `765611980000001${10 + index}`, name: `Sound ${index}`, npc: false }));
  const groups = find('sound', { ...source, players });
  assert.equal(groups.reduce((sum, group) => sum + group.results.length, 0), 8);
  assert.deepEqual(groups.map(group => group.title), ['Players', 'Actions']);
  assert.equal(groups[1]!.results.length, 1);
});

test('nothing fits', () => {
  assert.deepEqual(find('', source), []);
  assert.deepEqual(find('xyz', source), []);
});
