import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DISPLAY_FPS, NO_FPS_LIMIT, PRESETS } from '../../src/graphics.ts';
import { defaultSettings, type ViewerSettings } from '../../src/state/settings.ts';
import { rowsOf, SETTING_ROWS, settingRow, type RowValue, type SettingRow } from '../../src/state/settingsCatalog/index.ts';
import { backText, changedRows, fitValue, groupSections, isChanged, nextLevel, resetRow, rowHelp, sameText, tabSections, valueText } from '../../src/state/settingsCatalog/rows.ts';
import { nextValue, shareOf, typedValue, valueAt } from '../../src/state/settingsCatalog/scales.ts';
import { searchSettings } from '../../src/state/settingsCatalog/search.ts';
import type { SliderControl } from '../../src/state/settingsCatalog/types.ts';
import { addStep, takeBack, type UndoStep } from '../../src/state/settingsCatalog/undo.ts';

/** The names of all single values, such as `view.showPlayers`, with their values. */
function values(settings: object, prefix = ''): Map<string, unknown> {
  return new Map(Object.entries(settings).flatMap(([key, value]) =>
    typeof value === 'object' && value !== null ? [...values(value as object, `${prefix}${key}.`)] : [[`${prefix}${key}`, value] as const]));
}

const written = (before: ViewerSettings, after: ViewerSettings): string[] => {
  const old = values(before);
  return [...values(after)].filter(([key, value]) => old.get(key) !== value).map(([key]) => key);
};

/** All levels of a row, or some values of its slider. */
function examples({ control }: SettingRow): RowValue[] {
  if (control.kind === 'switch') return [true, false];
  if (control.kind === 'slider') return [0, 0.3, 0.5, 0.8, 1].map(share => valueAt(control, share));
  return control.levels.map(([level]) => level);
}

/** Rows that write the values of other rows as well. */
const BUNDLES = new Set(['quality', 'info']);

test('each value of the settings belongs to exactly one row', () => {
  const stored = SETTING_ROWS.flatMap(row => row.stores);
  assert.deepEqual([...stored].sort(), [...values(defaultSettings()).keys()].sort());
});

test('each of the 57 values of the versions before has its row', () => {
  const old = [
    ...['clan', 'labels', 'viewLines', 'showWiresPipes', 'showPlayers', 'showBuildings', 'showDoors', 'showDeployables', 'showPrefabs', 'earlyBases', 'overlayPlayers',
      'terrainMesh', 'terrainWireframe', 'terrainTexture', 'realPlayers', 'smoothMovement'].map(key => `view.${key}`),
    ...['showPlayerLabels', 'playerGear', 'playerBelt'].map(key => `labels.${key}`),
    ...['textures', 'filter', 'shadowQuality', 'shadowDistance', 'water', 'viewDistance', 'detail', 'trees', 'grass', 'grassDistance', 'players', 'effects', 'particles',
      'debris', 'edges', 'sharpen', 'resolution', 'upscale', 'hands', 'targetFps', 'maxFps', 'backgroundFps'].map(key => `graphics.${key}`),
    'nameDistance', 'dotDistance', 'decorDistance', 'fov', 'sensitivity', 'flySpeed', 'sound', 'volume', 'gameVolume', 'voiceVolume', 'ambientVolume',
    'hints', 'fps', 'stats', 'seconds', 'oneList',
  ];
  assert.equal(old.length, 57);
  const now: Record<string, string> = { 'view.viewLines': 'view.lookLines', 'graphics.viewDistance': 'graphics.treeDistance', decorDistance: 'graphics.treeDistance', hints: 'hintLevel' };
  for (const key of old) assert.equal(SETTING_ROWS.filter(row => row.stores.includes(now[key] ?? key)).length, 1, key);
});

test('a row shows what it was set to and writes only its own values', () => {
  for (const row of SETTING_ROWS) {
    for (const value of examples(row)) {
      const settings = defaultSettings(), after = row.set(settings, value);
      assert.deepEqual(settings, defaultSettings(), `${row.id} keeps the given settings`);
      assert.equal(row.get(after), value, `${row.id} ${value}`);
      if (BUNDLES.has(row.id) || row.id === 'nameDistance' || row.id === 'dotDistance') continue;
      assert.deepEqual(written(settings, after).filter(key => !row.stores.includes(key)), [], row.id);
    }
  }
});

test('names, help texts, and Quick keep to the rules of the page', () => {
  assert.equal(new Set(SETTING_ROWS.map(row => row.label)).size, SETTING_ROWS.length);
  assert.equal(new Set(SETTING_ROWS.map(row => row.id)).size, SETTING_ROWS.length);
  for (const row of SETTING_ROWS) assert.ok(row.help.length <= 110, `${row.id}: ${row.help.length} characters`);
  assert.deepEqual(rowsOf('quick').map(row => row.label), [
    'Quality', 'Volume', 'Voice chat', 'Mouse sensitivity', 'Field of view', 'Player info', 'Names in player view', 'Through walls', 'Show FPS', 'Key hints',
  ]);
  assert.deepEqual((['view', 'graphics', 'sound', 'controls', 'demo'] as const).map(tab => rowsOf(tab).length), [22, 25, 4, 4, 0]);
});

test('every standard fits its row, and nothing counts as changed at first', () => {
  const settings = defaultSettings();
  for (const row of SETTING_ROWS) {
    const base = row.base(settings);
    if (base !== null) assert.equal(fitValue(row, base), base, row.id);
  }
  assert.deepEqual(changedRows(settings), []);
});

test('the squares never end before the names, whichever of the two moves', () => {
  const near = settingRow('dotDistance').set(defaultSettings(), 50);
  assert.deepEqual([near.nameDistance, near.dotDistance], [50, 50]);
  const far = settingRow('nameDistance').set(defaultSettings(), 900);
  assert.deepEqual([far.nameDistance, far.dotDistance], [900, 900]);
});

test('info in the picture writes names and items, and Nothing keeps them', () => {
  const info = settingRow('info'), items = info.set(defaultSettings(), 'items');
  assert.deepEqual([items.labels.playerBelt, items.labels.playerGear, items.view.lookLines, items.infoHidden], [true, true, false, false]);
  const hidden = info.set(items, 'nothing');
  assert.deepEqual(hidden, { ...items, infoHidden: true });
  assert.equal(info.off!.set(hidden, false).labels.playerBelt, true);
  const own = settingRow('nameItems').set(defaultSettings(), 'belt');
  assert.equal(info.get(own), 'own');
  assert.equal(valueText(info, info.get(own)), 'own mix');
});

test('a preset stays the base of its parts', () => {
  const quality = settingRow('quality'), shadows = settingRow('shadowQuality');
  const low = quality.set(defaultSettings(), 'low');
  assert.equal(low.graphics.maxFps, DISPLAY_FPS);
  assert.equal(quality.state!(low), '');
  const mixed = settingRow('grass').set(shadows.set(low, 'high'), 'low');
  assert.equal(quality.get(mixed), 'low');
  assert.equal(quality.state!(mixed), '2 changed');
  assert.deepEqual(changedRows(mixed).map(row => row.id), ['shadowQuality', 'grass']);
  assert.equal(backText(shadows, mixed), 'Low');
  assert.equal(resetRow(mixed, shadows).graphics.shadowQuality, 'low');
  assert.deepEqual(quality.set(mixed, 'low'), low, 'the lit button takes the changes back');
  const { hands, ...rest } = PRESETS.ultra as Record<string, unknown>;
  assert.equal(hands, undefined);
  assert.ok(!('targetFps' in rest) && !('backgroundFps' in rest));
  const half = settingRow('resolution').set(defaultSettings(), 50);
  for (const preset of Object.keys(PRESETS)) {
    assert.equal(quality.set(defaultSettings(), preset).graphics.resolution, 100, preset);
    assert.equal(quality.set(half, preset).graphics.resolution, 50, `${preset} leaves the resolution alone`);
  }
});

test('mute is a change of the volume row, and raising the volume ends it', () => {
  const volume = settingRow('volume'), muted = { ...defaultSettings(), sound: false, volume: 30 };
  assert.ok(isChanged(volume, muted));
  assert.equal(volume.set(muted, 20).sound, false);
  assert.equal(volume.set(muted, 40).sound, true);
  assert.deepEqual(resetRow(muted, volume), defaultSettings());
});

test('the arrow keys stop at the ends of the levels', () => {
  const walls = settingRow('walls');
  assert.equal(nextLevel(walls, 'names', 1), 'bodies');
  assert.equal(nextLevel(walls, 'bodies', 1), null);
  assert.equal(nextLevel(walls, 'off', -1), null);
  assert.equal(nextLevel(settingRow('info'), 'own', 1), 'nothing');
});

test('the help tells the standard, the cost, and why a row does nothing', () => {
  const page = { gameFiles: true }, settings = defaultSettings();
  assert.deepEqual(rowHelp(settingRow('shadowQuality'), settings, page, false),
    { reason: null, help: 'How sharp shadows are, and how often they follow what moves.', facts: 'Standard: High. Cost: graphics card medium, CPU medium.' });
  assert.equal(rowHelp(settingRow('fov'), settings, page, true).facts, 'Standard: 60°. Also in View.');
  assert.equal(rowHelp(settingRow('quality'), settingRow('quality').set(settings, 'low'), page, false).facts, 'Standard: High.');
  assert.equal(rowHelp(settingRow('info'), settings, page, false).facts, 'Standard: Names.');
  const reason = (id: string, change: (settings: ViewerSettings) => ViewerSettings, gameFiles = true): string | null =>
    rowHelp(settingRow(id), change(settings), { gameFiles }, false).reason;
  assert.equal(reason('nameDistance', now => settingRow('names').set(now, false)), 'Turn on Player names first.');
  assert.equal(reason('shadowDistance', now => settingRow('shadowQuality').set(now, 'off')), 'Turn on Shadows first.');
  assert.equal(reason('upscale', now => now), 'Only used below 100 % resolution, or with Keep FPS at.');
  assert.equal(reason('upscale', now => settingRow('targetFps').set(now, 60)), null);
  assert.equal(reason('volume', now => now, false), 'Needs Rust on this PC.');
  assert.equal(reason('playerModels', now => settingRow('playerModels').set(now, 'clan'), false), null);
});

const slider = (id: string): SliderControl => settingRow(id).control as SliderControl;

test('every slider goes to its ends, and each round value has its place', () => {
  for (const { id, control } of SETTING_ROWS) {
    if (control.kind !== 'slider') continue;
    assert.deepEqual([valueAt(control, 0), valueAt(control, 1)], [control.min, control.max], id);
    assert.deepEqual([shareOf(control, control.min), shareOf(control, control.max)], [0, 1], id);
    for (let value = control.min; value < control.max;) {
      assert.equal(valueAt(control, shareOf(control, value)), value, `${id} ${value}`);
      const next = nextValue(control, value, 1);
      assert.ok(next > value, `${id} goes on after ${value}`);
      value = next;
    }
    assert.equal(nextValue(control, control.max, 1), control.max);
    assert.equal(nextValue(control, control.min, -1), control.min);
  }
});

test('near distances get more room, and steps are round', () => {
  const names = slider('nameDistance');
  assert.ok(shareOf(names, 100) > 0.2 && shareOf(names, 500) === 0.5);
  assert.deepEqual([nextValue(names, 95, 1), nextValue(names, 100, 1), nextValue(names, 500, 1), nextValue(names, 500, -1), nextValue(names, 100, -1), nextValue(names, 437, 1)], [100, 110, 550, 490, 95, 440]);
  const speed = slider('flySpeed');
  assert.deepEqual([nextValue(speed, 12, 1), nextValue(speed, 12, -1), nextValue(speed, 30, 1), nextValue(speed, 30, -1)], [18, 8, 40, 25]);
  assert.ok(shareOf(speed, 30) > shareOf(speed, 25) && shareOf(speed, 30) < shareOf(speed, 40));
  assert.equal(nextValue(slider('resolution'), 97, 1), 100);
});

test('words stand for the ends of the frame rates', () => {
  const max = settingRow('maxFps'), keep = settingRow('targetFps');
  assert.deepEqual([120, DISPLAY_FPS, NO_FPS_LIMIT].map(value => valueText(max, value)), ['120', 'Display', 'No limit']);
  assert.deepEqual([0, 60].map(value => valueText(keep, value)), ['Off', '60']);
});

test('a typed value may have its unit', () => {
  const speed = slider('flySpeed');
  assert.deepEqual(['0,5', '30 m/s', ' 12 ', '9999', 'fast', ''].map(text => typedValue(speed, text)), [0.5, 30, 12, 300, null, null]);
  assert.equal(typedValue(slider('fov'), '90°'), 90);
  assert.equal(typedValue(slider('volume'), '-5 %'), 0);
  assert.equal(typedValue(slider('maxFps'), '137'), 137);
});

test('undo takes back one step after the other and leaves later changes alone', () => {
  const quality = settingRow('quality');
  const start = settingRow('grass').set(settingRow('water').set(defaultSettings(), 'low'), 'off');
  const ultra = quality.set(start, 'ultra'), high = quality.set(ultra, 'high');
  let steps: readonly UndoStep[] = addStep(addStep([], { what: 'Quality Ultra', before: start, after: ultra }), { what: 'Quality High', before: ultra, after: high });
  let now: ViewerSettings = { ...high, volume: 10 };
  while (steps.length > 0) {
    now = takeBack(now, steps.at(-1)!);
    steps = steps.slice(0, -1);
  }
  assert.deepEqual(now, { ...start, volume: 10 });
});

test('undo keeps twenty steps and joins quick steps of one slider', () => {
  const steps = Array.from({ length: 25 }, (_, volume) => ({ ...defaultSettings(), volume }));
  const all = steps.slice(1).reduce<readonly UndoStep[]>((list, after, index) => addStep(list, { what: `Volume ${after.volume}`, before: steps[index]!, after }), []);
  assert.equal(all.length, 20);
  assert.equal(all.at(-1)!.what, 'Volume 24');
  const keyed = (index: number, atMs: number, id = 'volume'): UndoStep => ({ what: `${index}`, before: steps[index]!, after: steps[index + 1]!, keyed: { id, atMs } });
  const joined = [keyed(0, 0), keyed(1, 300), keyed(2, 600)].reduce<readonly UndoStep[]>(addStep, []);
  assert.deepEqual(joined.map(step => [step.what, step.before.volume, step.after.volume]), [['2', 0, 3]]);
  assert.equal(addStep(joined, keyed(3, 5000)).length, 2);
  assert.equal(addStep(joined, keyed(3, 700, 'fov')).length, 2);
});

test('rows stand under their groups, and hits under their tabs', () => {
  assert.deepEqual(groupSections('graphics').map(({ title, rows }) => [title, rows.length]),
    [[null, 1], ['Speed', 8], ['Textures', 2], ['Light', 2], ['World', 6], ['Players and effects', 4], ['Picture', 2]]);
  assert.deepEqual(groupSections('quick').map(({ title, rows }) => [title, rows.length]), [[null, 10]]);
  assert.deepEqual(groupSections('demo'), []);
  const hits = ['fov', 'seconds', 'grass', 'names'].map(settingRow);
  assert.deepEqual(tabSections(hits).map(({ title, rows }) => [title, rows.map(row => row.id)]), [['View', ['fov', 'names']], ['Clock', ['seconds']], ['Graphics', ['grass']]]);
  assert.equal(sameText('graphics', settingRow('quality').set(defaultSettings(), 'low')), 'Everything is as in Low.');
});

/** Each label of the settings before, with the row that has its place now. */
const OLD_LABELS: readonly (readonly [label: string, id: string])[] = [
  ['Names', 'names'], ['Belt items next to names', 'nameItems'], ['Clothing next to names', 'nameItems'], ['Name distance', 'nameDistance'],
  ['Clan colours', 'playerModels'], ['Realistic players', 'playerModels'], ['See players through walls', 'walls'], ['Field of view', 'fov'],
  ['Mouse sensitivity', 'sensitivity'], ['Fly speed', 'flySpeed'], ['Show key hints', 'hintLevel'], ['Graphics', 'quality'], ['Texture size', 'textures'],
  ['Texture filter', 'filter'], ['Shadows', 'shadowQuality'], ['Shadow distance', 'shadowDistance'], ['Water', 'water'], ['View distance', 'treeDistance'],
  ['Mesh quality', 'detail'], ['Objects', 'detail'], ['Trees and rocks', 'trees'], ['Grass', 'grass'], ['Grass distance', 'grassDistance'], ['Players', 'players'],
  ['Effects', 'effects'], ['Smoke and particles', 'particles'], ['Pieces of broken walls', 'debris'], ['Weapon in the player view', 'hands'], ['Smooth edges', 'edges'],
  ['Sharpen', 'sharpen'], ['Resolution', 'resolution'], ['Upscaling', 'upscale'], ['Hold frame rate', 'targetFps'], ['Max FPS', 'maxFps'],
  ['In the background', 'backgroundFps'], ['Show FPS', 'showFps'], ['Play sounds', 'volume'], ['Volume', 'volume'], ['Game', 'gameVolume'], ['Voice chat', 'voiceVolume'],
  ['Wind and nature', 'ambientVolume'], ['Show FPS and counters', 'moreNumbers'], ['Show times in seconds', 'seconds'], ['View direction of players', 'lookLines'],
  ['Buildings', 'buildings'], ['Doors', 'doors'], ['Deployables', 'deployables'], ['Vehicles, loot, and other objects', 'vehicles'], ['Bases from the start', 'earlyBases'],
  ['Wires and pipes', 'wires'], ['Names of all objects', 'objectNames'], ['Terrain', 'terrain'], ['Terrain colours', 'terrain'], ['Terrain grid', 'terrainGrid'],
  ['Smooth movement', 'smoothMovement'], ['Player dots up to', 'dotDistance'], ['Trees and rocks up to', 'treeDistance'], ['Group by clan', 'oneList'],
];

test('the search finds every label of the versions before', () => {
  const missed = OLD_LABELS.map(([label, id]) => ({ label, id, best: searchSettings(label).slice(0, 3).map(row => row.id) })).filter(({ id, best }) => !best.includes(id));
  assert.deepEqual(missed, []);
});

test('the search finds each row by its own label first', () => {
  for (const row of SETTING_ROWS) assert.equal(searchSettings(row.label)[0]?.id, row.id, row.label);
});

test('words that people know from elsewhere find their row first', () => {
  const words = [['graphics.fov', 'fov'], ['input.sensitivity', 'sensitivity'], ['audio.master', 'volume'], ['perf', 'showFps'], ['fov', 'fov'], ['sens', 'sensitivity'],
    ['xray', 'walls'], ['vsync', 'maxFps'], ['nametags', 'names'], ['draw distance', 'treeDistance'], ['mute', 'volume'], ['invert y', 'invertLook'], ['dlss', 'upscale'], ['walls', 'walls'], ['shadow', 'shadowQuality']];
  for (const [word, id] of words) assert.equal(searchSettings(word!)[0]?.id, id, word);
});

test('the search wants all words and finds nothing for others', () => {
  assert.deepEqual(searchSettings('  '), []);
  assert.deepEqual(searchSettings('shadow banana'), []);
  assert.ok(searchSettings('distance').length >= 5);
  assert.deepEqual(searchSettings('fsr').map(row => row.id).sort(), ['frameGeneration', 'upscale']);
  assert.ok(searchSettings('sound').every(row => row.id !== 'quality'));
});
