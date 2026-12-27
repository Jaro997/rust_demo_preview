// Rules of the page around the picture: buttons that fade, the size of the card, the line
// that says whose view it is, and the lines with keys.

import assert from 'node:assert/strict';
import test from 'node:test';
import { ButtonFade } from '../../src/state/buttonFade.ts';
import { cameraLine, hintsOf, stepText } from '../../src/state/hints.ts';
import { compactCard } from '../../src/state/layout.ts';
import { initialUiState } from '../../src/state/store.ts';
import { viewText } from '../../src/state/viewLine.ts';
import { isGone, stateNote } from '../../src/state/watched.ts';
import type { ActivityEvent, EntityState, Manifest, Snapshot } from '../../src/replay/types.ts';

test('the card is short when the panel above would get too small', () => {
  assert.equal(compactCard('settings', 1080), false);
  assert.equal(compactCard('events', 1080), false);
  assert.equal(compactCard('settings', 864), true);
  assert.equal(compactCard('events', 864), false);
  assert.equal(compactCard('settings', 560), true);
  assert.equal(compactCard('events', 560), true);
  assert.equal(compactCard(null, 560), false, 'alone it always fits');
});

test('the buttons come after 3 px and go 3 s after the last movement', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let now = 0, shown = false, held = false;
  const wait = (ms: number): void => { now += ms; t.mock.timers.tick(ms); };
  const fade = new ButtonFade(on => { shown = on; }, () => !held, () => now);
  fade.move(3);
  assert.equal(shown, false);
  fade.move(1);
  assert.equal(shown, true);
  wait(2000);
  fade.move(10);
  wait(2999);
  assert.equal(shown, true);
  wait(1);
  assert.equal(shown, false);
  // A pause or an open panel holds them. They go soon after it.
  held = true;
  fade.wake();
  wait(60_000);
  assert.equal(shown, true);
  held = false;
  wait(500);
  assert.equal(shown, false);
  fade.wake();
  fade.hide();
  assert.equal(shown, false);
  fade.stop();
});

const ID = '76561198000000001';
const died = (tMs: number, kind: ActivityEvent['kind'] = 'died', steamId = ID): ActivityEvent => ({ tMs, seq: tMs, kind, steamId, name: 'A', clanId: null });

test('the state of a player says since when', () => {
  const row = (components: object): EntityState => ({ entity: '1:0', components }) as unknown as EntityState;
  const note = (entity: EntityState | null, activity: ActivityEvent[], currentMs = 60_000, seen = 0): string | null => stateNote({
    ...initialUiState(), active: new Map(entity ? [[ID, entity]] : []), activity, recorderId: ID,
    snapshot: { tMs: currentMs } as Snapshot, manifest: { allDeaths: true } as Manifest,
    players: { players: [{ steamId: ID, observations: [{ tMs: seen, seq: 0, entity: '1:0', name: 'A' }] }] },
  }, ID);
  const well = { flags: { player: 256 } };
  assert.equal(note(row(well), []), null);
  assert.equal(note(row({ ...well, combat: { state: null, health: 20 } }), []), null, 'low health does not stop the picture');
  assert.equal(note(row({ flags: { player: 256 | 64 } }), []), 'downed');
  assert.equal(note(row({ flags: { player: 256 | 16 } }), []), 'asleep');
  assert.equal(note(row({ ...well, combat: { state: 1 } }), [died(56_000), died(58_000, 'died', 'other'), died(70_000)]), 'dead 0:04');
  assert.equal(note(row({ ...well, combat: { state: 1 } }), []), 'dead');
  assert.equal(note(null, [died(20_000, 'left')], 210_000), 'out of range 3:10');
  assert.equal(note(null, [died(20_000), died(30_000, 'disconnected')]), 'offline 0:30');
  assert.equal(note(null, []), 'out of range', 'he was there, and the demo does not say when he left');
  assert.equal(note(null, [], 5000, 9000), 'waiting');
  assert.deepEqual(['dead 0:04', 'offline', 'out of range 3:10', 'downed', 'waiting', null].map(isGone), [true, true, true, false, false, false]);
});

test('the view line says whose view it is', () => {
  const line = (...args: Parameters<typeof viewText>): string => {
    const { before, after, state } = viewText(...args);
    return `${before ? `${before} ` : ''}Runner21${state ? '  ' : ''}${after}`;
  };
  assert.equal(line('eyes', false, null), 'Runner21\'s view');
  assert.equal(line('eyes', true, null), 'Runner21  free look');
  assert.equal(line('follow', false, null), 'Following Runner21');
  assert.equal(line('eyes', false, 'downed'), 'Runner21  downed');
  assert.equal(line('follow', false, 'dead 0:04'), 'Runner21  dead 0:04');
  assert.equal(line('eyes', false, 'waiting'), 'Waiting for Runner21');
  assert.equal(viewText('eyes', true, 'dead 0:04').gone, true);
  assert.equal(viewText('eyes', true, 'asleep').gone, false);
});

test('each state of the camera and the hand has its line with at most four keys', () => {
  assert.equal(cameraLine('eyes', false, false), 'eyes');
  assert.equal(cameraLine('eyes', true, true), 'around');
  assert.equal(cameraLine('eyes', false, true), 'around');
  assert.equal(cameraLine('follow', true, false), 'follow');
  assert.equal(cameraLine('follow', false, false), 'cursor');
  assert.equal(cameraLine('free', true, false), 'free');
  for (const line of ['eyes', 'around', 'follow', 'free', 'cursor', 'pause', 'gone', 'aim-pointer', 'aim-crosshair'] as const) {
    const hints = hintsOf(line, 'Runner21');
    assert.ok(hints.length > 0 && hints.length <= 4, line);
    for (const { keys, text } of hints) assert.ok(keys !== '' && text !== '', line);
  }
  assert.ok(hintsOf('cursor', 'Runner21').some(hint => hint.text === 'Runner21\'s view'));
  assert.deepEqual(hintsOf('aim-pointer', '', false, true).map(hint => hint.text), ['menu'], 'nobody follows a player twice');
  assert.equal(hintsOf('cursor', '').some(hint => hint.text.includes('view')), false, 'a demo without a recorder');
});

test('the first steps are whole sentences', () => {
  const text = (...args: Parameters<typeof stepText>): string => stepText(...args).map(part => typeof part === 'string' ? part : part.keys).join('');
  assert.equal(text('look'), 'Click to look around');
  assert.match(text('fly'), /^W A S D to fly, \S+ up, \S+ down$/);
  assert.match(text('pointer'), /^\S+ brings the mouse pointer back and opens the player list$/);
});
