import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CameraDirector, type DirectorScene } from '../../src/state/cameraDirector.ts';
import { ReplayUI } from '../../src/state/replayUi.ts';
import { getSnapshot, update } from '../../src/state/store.ts';
import { clearMessage, slot } from '../../src/state/slot.ts';
import type { PlayerView } from '../../src/scene/worldObjects.ts';
import type { EntityState, Manifest, PlayerCatalog, Snapshot, Vec3 } from '../../src/replay/types.ts';

const A = '76561190000000001';
const B = '76561190000000002';

const C = '76561190000000003';

const row = (entity: string, steamId: string, name: string, clanId: string | null = null): EntityState =>
  ({ entity, components: { network: { prefabId: null, group: null }, player: { steamId, name }, ...(clanId && { affiliation: { clanId, teamId: null } }) } });
const snapshotOf = (...entities: EntityState[]): Snapshot => snapshotAt(0, ...entities);
const snapshotAt = (tMs: number, ...entities: EntityState[]): Snapshot => ({ tMs, afterSeq: 0, entities, chat: [], endpoints: [], activity: [], signals: [] });
const alice = row('1:0', A, 'Alice'), bob = row('2:0', B, 'Bob');

interface Look { eye: Vec3; own: boolean; cut: boolean }

function setup(): { ui: ReplayUI; director: CameraDirector; views: Map<string, PlayerView>; calls: string[]; looks: Look[]; scene: DirectorScene; concealed: () => string | null; watched: () => string | null; crowded: () => boolean; near: (distance: number) => void } {
  const ui = new ReplayUI();
  const calls: string[] = [], looks: Look[] = [];
  let concealed: string | null = null, watched: string | null = null, crowded = false;
  const views = new Map<string, PlayerView>([
    ['1:0', { feet: [1, 0, 0], eye: [1, 1.5, 0], direction: [0, 0, 1], run: null }],
    ['2:0', { feet: [2, 0, 0], eye: [2, 1.5, 0], direction: null, run: null }],
  ]);
  const log = (name: string) => (): void => { calls.push(name); };
  let followDistance = 5;
  const scene: DirectorScene = {
    controls: { position: [0, 0, 0], get followDistance() { return followDistance; }, free: log('free'), orbit: log('orbit'), track: log('track'), frameTarget: log('goTo'), pace: 0,
      look: (eye, _direction, { own, cut }) => { calls.push('look'); looks.push({ eye, own, cut }); } },
    playerView: entity => views.get(entity) ?? null,
    setConcealed: entity => { concealed = entity; },
    setWatched: entity => { watched = entity; },
    clearAround: eye => { crowded = eye !== null; },
  };
  const director = new CameraDirector(scene, ui);
  ui.camera = director;
  ui.setManifest({ demo: { name: 'demo', recorderId: A }, durationMs: 1000 } as unknown as Manifest);
  ui.setPlayers({ players: [] } as PlayerCatalog);
  ui.show(snapshotOf(alice, bob), 1000);
  clearMessage();
  return { ui, director, views, calls, looks, scene, concealed: () => concealed, watched: () => watched, crowded: () => crowded, near: distance => { followDistance = distance; } };
}

test('a follow camera next to the body hides it, without flicker', () => {
  const { director, concealed, near } = setup();
  director.follow(B);
  director.frame();
  for (const [distance, hidden] of [[5, null], [0.9, '2:0'], [1.1, '2:0'], [1.3, null], [1.1, null]] as const) {
    near(distance);
    director.frame();
    assert.equal(concealed(), hidden, `${distance} m`);
  }
});

test('Follow keeps an exact angle only when it begins', () => {
  const { director, scene } = setup(), asked: unknown[] = [];
  scene.controls.orbit = (_focus, exact) => { asked.push(exact); };
  director.follow(B, true);
  director.frame();
  director.follow(A);
  director.frame();
  assert.deepEqual(asked, [true, false]);
});

test('the distance goes from the camera to the eyes, and nobody without a place has one', () => {
  const { director, scene } = setup();
  (scene.controls as { position: Vec3 }).position = [1, 1.5, -4];
  assert.equal(director.distanceTo('1:0'), 4);
  assert.equal(director.distanceTo('7:0'), null);
});

test('a demo starts in the view of its recorder, whose own body is hidden', () => {
  const { director, calls, concealed, crowded } = setup();
  director.start(A);
  director.frame();
  assert.equal(crowded(), true, 'bodies around the eyes are out of the way');
  assert.equal(getSnapshot().mode, 'eyes');
  assert.equal(concealed(), '1:0');
  assert.deepEqual(calls, ['look']);
  director.free();
  assert.equal(crowded(), false);
  director.start(null);
  assert.equal(getSnapshot().mode, 'free');
});

test('player view without a recorded direction becomes follow', () => {
  const { director, calls, concealed } = setup();
  director.eyes(B);
  director.frame();
  assert.equal(getSnapshot().mode, 'follow');
  assert.equal(concealed(), null);
  assert.deepEqual(calls, ['orbit']);
});

test('a followed player who disappears is waited for and picked up again', () => {
  const { ui, director, calls } = setup();
  director.follow(B);
  director.frame();
  director.frame();
  ui.show(snapshotOf(alice), 1000);
  director.frame();
  assert.equal(getSnapshot().targetWaiting, true);
  assert.deepEqual(calls, ['orbit', 'track'], 'the camera holds still');
  ui.show(snapshotOf(alice, row('1:0', B, 'Bob')), 1000);
  director.frame();
  assert.equal(getSnapshot().targetWaiting, false);
  assert.equal(calls.at(-1), 'track');
});

const target = (): string => `${getSnapshot().mode} ${getSnapshot().targetSteamId}`;

test('to watch another player keeps the view, and from the free camera it is Follow', () => {
  const { ui, director, looks } = setup();
  director.watch(B);
  assert.equal(target(), `follow ${B}`);
  director.watch(A);
  assert.equal(target(), `follow ${A}`);
  director.eyes(A);
  director.frame();
  update(s => { s.looking = true; });
  ui.select(A);
  director.watch(B);
  director.frame();
  assert.equal(target(), `eyes ${B}`, 'nobody needs to know where he looks while the user looks around');
  assert.deepEqual(looks.at(-1), { eye: [2, 1.5, 0], own: true, cut: true });
  assert.equal(getSnapshot().selectedSteamId, B, 'the gear of the watched player goes along');
  ui.select(A);
  director.watch(C);
  assert.equal(getSnapshot().selectedSteamId, A, 'the gear of somebody else stays');
});

test('the next player begins with his own direction, and the mouse goes on from there', () => {
  const { director, views, looks, watched } = setup();
  views.set('2:0', { ...views.get('2:0')!, direction: [1, 0, 0] });
  director.eyes(A);
  director.frame();
  update(s => { s.looking = true; });
  director.watch(B);
  director.frame();
  director.frame();
  assert.deepEqual(looks.slice(-2).map(({ own }) => own), [false, true]);
  assert.equal(getSnapshot().looking, true);
  assert.equal(watched(), '2:0');
  director.free();
  assert.equal(watched(), null);
});

test('no message stays that names the player before', () => {
  const { ui, director } = setup();
  ui.show(snapshotOf(row('1:0', A, 'Alice', '7'), row('2:0', B, 'Bob', '7')), 1000);
  const teach = (): void => { director.neighbour(1); };
  director.follow(A);
  for (let i = 0; i < 8; i++) teach();
  ui.say('Double-click Alice to follow.');
  teach();
  assert.equal(slot.get().message, null);
  ui.say('It failed.', 'error');
  teach();
  assert.equal(slot.get().message?.text, 'It failed.');
});

test('to look around begins at the aim of the player, also when it comes late', () => {
  const { director, views, looks } = setup();
  director.eyes(A);
  update(s => { s.looking = true; });
  director.frame();
  assert.deepEqual(looks.at(-1), { eye: [1, 1.5, 0], own: false, cut: true });
  director.frame();
  assert.deepEqual(looks.at(-1), { eye: [1, 1.5, 0], own: true, cut: false });
  views.set('1:0', { ...views.get('1:0')!, direction: null });
  director.frame();
  assert.equal(target(), `eyes ${A}`);
});

test('a jump in time is a cut, and normal playback is not', () => {
  const { ui, director, looks } = setup();
  director.eyes(A);
  director.frame();
  const at = (tMs: number): boolean => { ui.show(snapshotAt(tMs, alice, bob), 1000); director.frame(); return looks.at(-1)!.cut; };
  assert.equal(at(100), false);
  assert.equal(at(5000), true);
  assert.equal(at(4900), true);
  ui.setSpeed(10);
  assert.equal(at(8900), false, 'a fast replay takes long steps');
});

test('the camera knows how fast the replay runs, and that it stands', () => {
  const { ui, director, scene } = setup();
  ui.setSpeed(4);
  director.frame();
  assert.equal(scene.controls.pace, 0);
  ui.setPlaying(true);
  director.frame();
  assert.equal(scene.controls.pace, 4);
});

test('Q and E go through the clan of the watched player in the order of the list', () => {
  const { ui, director, views } = setup();
  views.set('3:0', { feet: [3, 0, 0], eye: [3, 1.5, 0], direction: [0, 0, 1], run: null });
  const mates = [row('1:0', A, 'Zed', '5'), row('2:0', B, 'Bob', '5'), row('3:0', C, 'Carl', '5')];
  ui.show(snapshotOf(...mates, row('4:0', '76561190000000004', 'Adam', '9')), 1000);
  director.follow(A);
  const steps = (...by: (1 | -1)[]): string[] => by.map(step => { director.neighbour(step); return target(); });
  assert.deepEqual(steps(1, 1, 1, -1, -1, -1), [B, C, A, C, B, A].map(id => `follow ${id}`));
  director.eyes(A);
  assert.deepEqual(steps(1), [`eyes ${C}`], 'the aim of Bob is not recorded');
  update(s => { s.looking = true; });
  assert.deepEqual(steps(-1), [`eyes ${B}`], 'looking around does not need it');
});

test('without anybody else in the group, Q and E only say so', () => {
  const { ui, director } = setup();
  ui.show(snapshotOf(row('1:0', A, 'Alice', '5'), row('2:0', B, 'Bob', '6')), 1000);
  director.neighbour(1);
  assert.equal(slot.get().message, null, 'the free camera watches nobody');
  director.follow(A);
  director.neighbour(1);
  assert.equal(target(), `follow ${A}`);
  assert.equal(slot.get().message?.text, 'Nobody else of this group is here. Tab shows all players.');
});

test('a watched player who is gone still has a clan to go on with', () => {
  const { ui, director } = setup();
  const mate = row('2:0', B, 'Bob', '5');
  ui.setManifest({ demo: { name: 'demo', recorderId: C }, durationMs: 1000 } as unknown as Manifest);
  ui.setPlayers({ players: [{ steamId: A, observations: [{ tMs: 0, name: 'Alice', entity: '1:0' }] }] } as unknown as PlayerCatalog);
  ui.show(snapshotOf(row('1:0', A, 'Alice', '5'), mate, row('3:0', C, 'Carl', '9')), 1000);
  director.follow(A);
  director.frame();
  ui.show(snapshotOf(mate, row('3:0', C, 'Carl', '9')), 1000);
  director.frame();
  director.neighbour(1);
  assert.equal(target(), `follow ${B}`);
});

test('going to a player leaves the camera free, and an absent player only gives a message', () => {
  const { ui, director, calls } = setup();
  director.follow(A);
  director.goTo(B);
  assert.equal(getSnapshot().mode, 'free');
  assert.equal(calls.at(-1), 'goTo');
  ui.show(snapshotOf(alice), 1000);
  director.goTo(B);
  assert.equal(calls.length, 2);
  assert.match(slot.get().message?.text ?? '', /is out of range/);
});
