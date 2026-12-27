import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import type { ReplaySound } from '../../src/audio/replaySound.ts';
import type { ReplayScene } from '../../src/scene/replayScene.ts';
import { bindSettings } from '../../src/state/applySettings.ts';
import type { ReplayUI } from '../../src/state/replayUi.ts';
import { defaultSettings, type ViewerSettings } from '../../src/state/settings.ts';
import { settingRow, type RowValue } from '../../src/state/settingsCatalog/index.ts';

/** The page, a scene, and a sound that only note what they were told. */
function setup(t: TestContext) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const calls: string[] = [], quit = new AbortController();
  const note = (name: string) => (): void => { calls.push(name); };
  const controls = new Proxy({} as Record<string, unknown>, { set(target, key, value) { calls.push(`${String(key)} ${value}`); target[String(key)] = value; return true; } });
  const scene = {
    controls, catalogLoad: Promise.resolve(), gameFiles: false,
    applyViewToggles: note('view'), setPlayerLabelDistances: note('distances'), setInfoRules: note('rules'),
    setGraphics: ({ resolution, grass }: ViewerSettings['graphics']) => { calls.push(`graphics ${resolution} ${grass}`); },
  } as unknown as ReplayScene;
  const facts: boolean[] = [];
  const ui = { onSettings: () => undefined, setGameFiles: (there: boolean) => { facts.push(there); } } as unknown as ReplayUI;
  bindSettings(ui, scene, { configure: note('sound') } as unknown as ReplaySound, quit.signal);
  let settings = defaultSettings();
  const set = (id: string, value: RowValue): string[] => {
    calls.length = 0;
    settings = settingRow(id).set(settings, value);
    ui.onSettings(settings);
    return [...calls];
  };
  return { ui, set, first: settings, calls, facts, quit, tick: (ms: number) => { calls.length = 0; t.mock.timers.tick(ms); return [...calls]; } };
}

test('the first settings and those of a new demo apply as a whole', async t => {
  const { ui, calls, facts } = setup(t);
  ui.onSettings(defaultSettings());
  const all = ['sound', 'view', 'distances', 'rules', 'graphics 100 high', 'fov 60', 'sensitivity 1', 'invert false', 'speed 12'];
  assert.deepEqual(calls, all);
  calls.length = 0;
  ui.onSettings(defaultSettings(), true);
  assert.deepEqual(calls, all);
  await Promise.resolve();
  assert.deepEqual(facts, [false], 'the page learns that the files of the game are missing');
});

test('a change reaches only the part that it is about', t => {
  const { ui, set, first } = setup(t);
  ui.onSettings(first);
  assert.deepEqual(set('volume', 20), ['sound']);
  assert.deepEqual(set('fov', 90), ['fov 90']);
  assert.deepEqual(set('nameItems', 'belt'), ['view']);
  assert.deepEqual(set('walls', 'bodies'), ['view']);
  assert.deepEqual(set('walls', 'off'), ['view', 'rules']);
  assert.deepEqual(set('nameDistance', 200), ['distances']);
  assert.deepEqual(set('flySpeed', 40), ['speed 40']);
  assert.deepEqual(set('hintLevel', 'off'), []);
});

test('values that make new buffers apply now and then during a drag, and the last one always', t => {
  const { ui, set, first, tick, quit } = setup(t);
  ui.onSettings(first);
  tick(1000);
  assert.deepEqual(set('resolution', 95), ['graphics 95 high'], 'the first step shows at once');
  assert.deepEqual(set('resolution', 90), []);
  assert.deepEqual(set('resolution', 85), []);
  assert.deepEqual(tick(149), []);
  assert.deepEqual(tick(1), ['graphics 85 high']);
  assert.deepEqual(tick(150), []);
  assert.deepEqual(set('resolution', 80), ['graphics 80 high']);
  assert.deepEqual(set('resolution', 75), []);
  assert.deepEqual(set('grass', 'low'), ['graphics 75 low'], 'another value does not wait');
  assert.deepEqual(set('resolution', 70), []);
  quit.abort();
  assert.deepEqual(tick(1000), [], 'nothing applies after the page closed');
});
