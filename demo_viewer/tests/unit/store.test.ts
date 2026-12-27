import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getSnapshot, initialUiState, subscribe, update, type UiState } from '../../src/state/store.ts';
import { slot } from '../../src/state/slot.ts';
import { defaultSettings } from '../../src/state/settings.ts';
import { settingRow } from '../../src/state/settingsCatalog/index.ts';
import { undo } from '../../src/state/settingsCatalog/undo.ts';
import { ReplayUI } from '../../src/state/replayUi.ts';
import type { EntityState, Manifest, PlayerCatalog, Snapshot } from '../../src/replay/types.ts';

const A = '76561190000000001';
const B = '76561190000000002';

const manifest = { demo: { name: 'demo', recorderId: null }, durationMs: 1000 } as unknown as Manifest;
const players: PlayerCatalog = { players: [
  { steamId: A, observations: [{ tMs: 0, seq: 1, entity: null, name: 'Alice' }] },
  { steamId: B, observations: [{ tMs: 0, seq: 1, entity: '2:0', name: 'Bob' }] },
] };
const row = (entity: string, steamId: string, name: string, clanId: string | null): EntityState =>
  ({ entity, components: { network: { prefabId: null, group: null }, player: { steamId, name }, ...(clanId ? { affiliation: { clanId, teamId: null } } : {}) } });
const snapshot: Snapshot = { tMs: 0, afterSeq: 0, entities: [row('2:0', B, 'Bob', '42')], chat: [], endpoints: [], activity: [], signals: [] };

const resetState = (): void => { update(state => { Object.assign(state, initialUiState()); }); };

test('update publishes once per top-level field change and honours unsubscribe', () => {
  resetState();
  const seen: UiState[] = [];
  const stop = subscribe(() => seen.push(getSnapshot()));
  update(s => { s.statusMessage = 'x'; });
  assert.equal(seen.length, 1);
  update(s => { s.statusMessage = 'x'; });
  assert.equal(seen.length, 1, 'an identical value must not publish');
  update(s => { s.statusMessage = 'y'; });
  assert.equal(seen.length, 2);
  stop();
  update(s => { s.statusMessage = 'z'; });
  assert.equal(seen.length, 2, 'an unsubscribed listener must not receive updates');
});

test('facade status, manifest, and warning fields', () => {
  const ui = new ReplayUI();
  ui.setManifest(manifest, 'clip');
  let s = getSnapshot();
  assert.equal(s.fileName, 'clip.rustreplay');
  assert.equal(s.durationMs, 1000);
  assert.deepEqual(s.warnings, []);
  assert.equal(s.exportActivityUnavailable, true, 'the open phase keeps export unavailable');

  ui.setPhase('ready');
  s = getSnapshot();
  assert.equal(s.phase, 'ready');
  assert.equal(s.statusMessage, 'Ready. Paused at 0.');

  ui.setLogStatus('Exported 3 chat records.');
  assert.equal(slot.get().message?.text, 'Exported 3 chat records.');

  ui.setWarnings(['a', 'b']);
  assert.deepEqual(getSnapshot().warnings, ['a', 'b']);
});

test('selecting a player opens the card and does not touch the camera', () => {
  const ui = new ReplayUI();
  const selected: (string | null)[] = [];
  ui.onSelect = entity => { selected.push(entity); };
  ui.setManifest(manifest);
  ui.setPlayers(players);
  ui.show(snapshot, 1000);

  ui.select(B);
  assert.equal(getSnapshot().selectedSteamId, B);
  assert.equal(getSnapshot().mode, 'free');
  assert.equal(ui.selectedEntity(), '2:0');
  assert.equal(ui.steamIdOf('2:0'), B);
  ui.select(A);
  assert.equal(ui.selectedEntity(), null, 'Alice is not here right now');
  ui.select(null);
  assert.deepEqual(selected, ['2:0', null, null]);
});

test('the start camera is set once per demo', () => {
  const ui = new ReplayUI();
  let starts = 0;
  ui.onStart = () => { starts++; };
  ui.setManifest(manifest, 'one');
  ui.show(snapshot, 1000);
  ui.show(snapshot, 1000);
  assert.equal(starts, 1);
  ui.reset();
  ui.setManifest(manifest, 'one');
  ui.show(snapshot, 1000);
  assert.equal(starts, 2, 'the same file opened again starts again');
});

test('settings reach the scene, stay in their limits, and survive a new demo', () => {
  const ui = new ReplayUI();
  const seen: [fov: number, whole: boolean][] = [];
  ui.onSettings = (settings, whole = false) => { seen.push([settings.fov, whole]); };
  const fov = settingRow('fov');
  ui.setSetting(fov, 90);
  ui.setSetting(fov, 999);
  ui.setSetting(fov, Number.NaN);
  ui.setSetting(fov, 120);
  ui.setSetting(settingRow('playerModels'), 'clan');
  ui.reset();
  assert.deepEqual(seen, [[90, false], [120, false], [120, false], [120, true]], 'the same value again changes nothing');
  assert.equal(getSnapshot().settings.view.realPlayers, false);
  ui.resetSettings();
  assert.deepEqual(getSnapshot().settings, defaultSettings());
});

test('undo takes back rows, one drag at a time, and not the keys of the page', () => {
  const ui = new ReplayUI();
  ui.resetSettings();
  undo.set({ steps: [] });
  const now = () => getSnapshot().settings;
  ui.setSetting(settingRow('quality'), 'low');
  for (const value of [70, 80, 90]) ui.slideSetting(settingRow('fov'), value);
  assert.equal(undo.get().steps.length, 1, 'a drag counts when it ends');
  ui.endSlide(settingRow('fov'));
  ui.setNumber('volume', 20);
  assert.deepEqual(undo.get().steps.map(step => step.what), ['Quality Low', 'Field of view 90°']);
  ui.undo();
  assert.deepEqual([now().fov, now().preset, now().volume], [60, 'low', 20]);
  ui.undo();
  ui.undo();
  assert.deepEqual(now(), { ...defaultSettings(), volume: 20 });
  ui.endSlide(settingRow('fov'));
  assert.equal(undo.get().steps.length, 0, 'a click on a slider without a change is no step');
});

test('the keys for sound, info, and walls go through their states', () => {
  const ui = new ReplayUI();
  ui.resetSettings();
  const now = () => getSnapshot().settings;
  assert.equal(ui.toggleSound(), false);
  ui.setNumber('volume', 60);
  assert.deepEqual([now().sound, now().volume], [true, 60], 'raising the volume turns the sound on');
  ui.setNumber('volume', 0);
  assert.equal(ui.toggleSound(), true);
  assert.equal(now().volume, 50, 'sound on at volume 0 would be silent');
  assert.equal(ui.toggleInfo(), false);
  assert.equal(ui.toggleInfo(), true);
  assert.deepEqual([ui.nextWalls(), ui.nextWalls(), ui.nextWalls()], ['Names and bodies', 'Off', 'Names']);
  ui.setFlag('oneList', true);
  assert.equal(now().oneList, true);
});

test('a new facade resets the store and dispose is idempotent', () => {
  const ui = new ReplayUI();
  ui.setPhase('ended');
  ui.setLogStatus('done');
  assert.equal(getSnapshot().phase, 'ended');

  let disposals = 0;
  const fresh = new ReplayUI(() => { disposals++; });
  const s = getSnapshot();
  assert.equal(s.phase, 'open');
  assert.equal(s.statusMessage, '');
  fresh.dispose();
  fresh.dispose();
  assert.equal(disposals, 1);
});
