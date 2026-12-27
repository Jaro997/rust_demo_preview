import assert from 'node:assert/strict';
import { test } from 'node:test';
import { defaultGraphics, NO_FPS_LIMIT, PRESETS } from '../../src/graphics.ts';
import { defaultSettings, type ViewerSettings } from '../../src/state/settings.ts';
import { settingRow } from '../../src/state/settingsCatalog/index.ts';
import { changedRows } from '../../src/state/settingsCatalog/rows.ts';
import { loadSettings, parseOldSettings, parseSettings, saveSettings, storedText } from '../../src/state/settingsStorage.ts';

/** A whole file as the version before wrote it, with some values changed. */
const oldFile = ({ graphics, view, labels, ...rest }: { graphics?: object; view?: object; labels?: object; [key: string]: unknown } = {}): string => JSON.stringify({
  graphics: {
    textures: 'quarter', filter: '4x', shadowQuality: 'high', shadowDistance: 560, water: 'high', viewDistance: 125, detail: 'high', trees: 'high', grass: 'high',
    grassDistance: 125, players: 'high', effects: 'all', particles: 'high', debris: true, edges: '4x', sharpen: 0, resolution: 100, upscale: 'fsr',
    hands: true, targetFps: 'off', maxFps: 'display', backgroundFps: '60', ...graphics,
  },
  view: {
    clan: true, labels: false, viewLines: true, showWiresPipes: false, showPlayers: true, showBuildings: true, showDoors: true, showDeployables: true, showPrefabs: true,
    earlyBases: true, overlayPlayers: false, terrainMesh: true, terrainWireframe: false, terrainTexture: true, realPlayers: true, smoothMovement: true, ...view,
  },
  labels: { showPlayerLabels: true, playerGear: false, playerBelt: false, ...labels },
  nameDistance: 100, dotDistance: 500, decorDistance: 800, fov: 60, sensitivity: 100, flySpeed: 25, sound: true, volume: 50, gameVolume: 100, voiceVolume: 100,
  ambientVolume: 60, hints: true, fps: false, stats: false, seconds: false, oneList: false, ...rest,
});

const changedIds = (settings: ViewerSettings): string[] => changedRows(settings).map(row => row.id);
const LOW = { textures: 'eighth', filter: '2x', shadowQuality: 'low', shadowDistance: 140, water: 'low', viewDistance: 75, detail: 'low', trees: 'low', grass: 'off', grassDistance: 50,
  players: 'low', particles: 'low', debris: false, edges: 'fxaa', sharpen: 50, resolution: 75 };

test('an untouched old file gets the new standards and keeps the hand of the user', () => {
  const now = parseOldSettings(oldFile());
  assert.deepEqual(now, { ...defaultSettings(), flySpeed: 25, sensitivity: 100 });
  assert.equal(now.view.lookLines, false, 'the lines of the versions before were on for everybody');
  assert.deepEqual(changedIds(now), ['flySpeed']);
});

test('no old file gives the standards', () => {
  const now = parseOldSettings(null);
  assert.deepEqual(now, defaultSettings());
  assert.deepEqual([now.flySpeed, now.sensitivity], [12, 100]);
});

test('an old preset with two changes keeps both', () => {
  const now = parseOldSettings(oldFile({ graphics: { ...LOW, grass: 'high', water: 'medium' } }));
  assert.equal(now.preset, 'low');
  assert.deepEqual(changedIds(now), ['water', 'grass', 'flySpeed']);
  assert.deepEqual(now.graphics, { ...defaultGraphics(), ...PRESETS.low, grass: 'high', water: 'medium' });
});

test('old frame rates become numbers, and the resolution starts at 100 %', () => {
  const { graphics } = parseOldSettings(oldFile({ graphics: { ...LOW, maxFps: '144', targetFps: '120' } }));
  assert.deepEqual([graphics.resolution, graphics.maxFps, graphics.targetFps], [100, 144, 120]);
  assert.equal(parseOldSettings(oldFile({ graphics: { maxFps: 'unlimited' } })).graphics.maxFps, NO_FPS_LIMIT);
});

test('low graphics with high shadows are the preset Low with one change', () => {
  const now = parseOldSettings(oldFile({ graphics: { ...LOW, shadowQuality: 'high' } }));
  assert.equal(now.preset, 'low');
  assert.equal(now.graphics.shadowQuality, 'high');
  assert.equal(settingRow('quality').state!(now), '1 changed');
});

test('the two old distances of trees become one', () => {
  assert.equal(parseOldSettings(oldFile({ graphics: LOW, decorDistance: 1000 })).graphics.treeDistance, 750);
  assert.equal(parseOldSettings(oldFile({ graphics: LOW })).graphics.treeDistance, PRESETS.low.treeDistance);
  assert.equal(parseOldSettings(oldFile({ decorDistance: 2000 })).graphics.treeDistance, 2000);
});

test('clan colours that were off give grey simple players', () => {
  const real = parseOldSettings(oldFile({ view: { clan: false } }));
  assert.equal(settingRow('playerModels').get(real), 'rust', 'real players never had clan colours');
  const simple = parseOldSettings(oldFile({ view: { clan: false, realPlayers: false } }));
  assert.equal(settingRow('playerModels').get(simple), 'grey');
});

test('frame rate and counters that were on stay on', () => {
  const shown = (file: string): boolean[] => { const { fps, stats } = parseOldSettings(file); return [fps, stats]; };
  assert.deepEqual([shown(oldFile({ fps: true, stats: true })), shown(oldFile({ stats: true })), shown(oldFile({ fps: true }))], [[true, true], [true, true], [true, false]]);
});

test('other old choices keep their meaning', () => {
  const now = parseOldSettings(oldFile({ hints: false, fov: 90, sound: false, seconds: true, view: { overlayPlayers: true, terrainTexture: false }, labels: { playerBelt: true } }));
  assert.deepEqual(changedIds(now), ['nameItems', 'walls', 'fov', 'terrain', 'volume', 'flySpeed', 'hintLevel', 'seconds']);
  assert.deepEqual([now.hintLevel, now.fov, now.sound, now.volume, settingRow('terrain').get(now)], ['off', 90, false, 50, 'grey']);
  const names = parseOldSettings(oldFile({ dotDistance: 50 }));
  assert.deepEqual([names.nameDistance, names.dotDistance], [100, 100], 'names showed up to their own distance');
});

test('files of still older versions are read', () => {
  assert.equal(parseOldSettings('{"view":{"simpleGraphics":true}}').preset, 'low');
  assert.equal(parseOldSettings('{"view":{"simpleGraphics":false}}').preset, 'high');
  const old = { textures: 'eighth', detail: 'low', water: 'high', edges: '4x', effects: 'all', resolution: 100, viewDistance: 75, shadows: false, grass: false, debris: false, hands: true };
  const { graphics } = parseOldSettings(JSON.stringify({ graphics: old }));
  assert.deepEqual([graphics.shadowQuality, graphics.grass, graphics.grassDistance, graphics.trees, graphics.debris], ['off', 'off', 75, 'low', false]);
  const { graphics: on } = parseOldSettings(JSON.stringify({ graphics: { ...old, shadows: true, grass: true } }));
  assert.deepEqual([on.shadowQuality, on.grass], ['high', 'high']);
});

test('damaged old values fall back or are clamped', () => {
  assert.deepEqual(parseOldSettings('{'), defaultSettings());
  assert.deepEqual(parseOldSettings('3'), { ...defaultSettings(), flySpeed: 25 });
  const now = parseOldSettings('{"fov":500,"flySpeed":"fast","graphics":{"textures":"huge","shadowQuality":"high"},"view":{"labels":3},"extra":1}');
  assert.deepEqual(now, { ...defaultSettings(), fov: 120, flySpeed: 25 });
});

test('the new file holds only differences, and all of them come back', () => {
  assert.deepEqual(JSON.parse(storedText(defaultSettings(), 5)), { v: 2, savedAt: 5, preset: 'high', set: {} });
  const fov = settingRow('fov').set(defaultSettings(), 90);
  assert.deepEqual(JSON.parse(storedText(fov, 5)), { v: 2, savedAt: 5, preset: 'high', set: { fov: 90 } });
  const changes: [string, string | number | boolean][] = [['quality', 'low'], ['shadowQuality', 'high'], ['nameDistance', 800], ['nameItems', 'belt'], ['walls', 'off'], ['playerModels', 'grey'],
    ['terrain', 'off'], ['showFps', true], ['moreNumbers', true], ['maxFps', 144], ['resolution', 80], ['volume', 35], ['hintLevel', 'always'], ['oneList', true], ['invertLook', true], ['eyesNames', 'all'], ['treeDistance', 1234]];
  const mixed = changes.reduce((settings, [id, value]) => settingRow(id).set(settings, value), defaultSettings());
  const muted = { ...mixed, sound: false, infoHidden: true };
  for (const settings of [mixed, muted, settingRow('dotDistance').set(defaultSettings(), 40)]) assert.deepEqual(parseSettings(storedText(settings, 1)), settings);
});

test('unknown rows and bad values of a new file are skipped', () => {
  const read = parseSettings('{"v":2,"preset":"nice","set":{"fov":500,"walls":"glass","later":1,"doors":"yes","quality":"low"},"off":["fov","volume",3]}');
  assert.deepEqual(read, { ...defaultSettings(), fov: 120, sound: false });
  assert.deepEqual(parseSettings('{"v":2}'), defaultSettings());
  for (const text of [null, '{', '{"v":3}', '{"fov":90}', '7']) assert.equal(parseSettings(text), null);
});

test('the old file is read once and stays as it is', () => {
  const stored = new Map([['rust-demo-preview.viewer', oldFile({ fov: 90 })]]);
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, text: string) => { stored.set(key, text); } } });
  try {
    assert.equal(loadSettings().fov, 90);
    saveSettings({ ...loadSettings(), fov: 70 });
    assert.equal(loadSettings().fov, 70);
    assert.equal(stored.get('rust-demo-preview.viewer'), oldFile({ fov: 90 }));
    assert.ok(JSON.parse(stored.get('rust-demo-preview.viewer.2')!).savedAt > 0);
  } finally { Reflect.deleteProperty(globalThis, 'localStorage'); }
});
