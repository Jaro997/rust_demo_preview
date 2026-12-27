import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CameraDirector } from '../../src/state/cameraDirector.ts';
import { changesCamera, Jumps, JumpStack, type CameraPose, type JumpTarget } from '../../src/state/jump.ts';
import { ReplayUI } from '../../src/state/replayUi.ts';
import { forgetShown } from '../../src/state/shown.ts';
import { clearMessage, slot } from '../../src/state/slot.ts';
import { getSnapshot, update } from '../../src/state/store.ts';
import type { EntityState, Manifest, PlayerCatalog, Snapshot } from '../../src/replay/types.ts';

const A = '76561190000000001', B = '76561190000000002', C = '76561190000000003';
const NAMES: Record<string, string> = { [A]: 'Runner21', [B]: 'outcast', [C]: 'Dex' };
const row = (steamId: string): EntityState =>
  ({ entity: steamId, components: { network: { prefabId: null, group: null }, player: { steamId, name: NAMES[steamId] } } });

interface Setup {
  ui: ReplayUI;
  jumps: Jumps;
  /** What the camera was told. */
  calls: string[];
  seeks: number[];
  /** The picture of the newest seek is there, with these players. */
  arrive(...players: string[]): void;
  message(): string | null;
  pose: { now: CameraPose };
  clock: { now: number };
}

function setup(): Setup {
  forgetShown();
  clearMessage();
  const ui = new ReplayUI(), calls: string[] = [], seeks: number[] = [], clock = { now: 0 };
  const pose = { now: { position: [1, 2, 3], direction: [0, 0, 1] } as CameraPose };
  let then: (() => void) | null = null;
  const look = (mode: 'follow' | 'eyes') => (steamId: string): void => { calls.push(`${mode} ${NAMES[steamId]}`); ui.setCameraMode(mode, steamId); };
  ui.camera = {
    follow: look('follow'),
    eyes: look('eyes'),
    watch: (steamId: string) => { look(getSnapshot().mode === 'free' ? 'follow' : getSnapshot().mode as 'follow' | 'eyes')(steamId); },
    free: () => { calls.push('free'); ui.setCameraMode('free', null); },
    goTo: (steamId: string) => { calls.push(`near ${NAMES[steamId]}`); ui.setCameraMode('free', steamId); },
  } as unknown as CameraDirector;
  const show = (tMs: number, players: string[]): void =>
    ui.show({ tMs, afterSeq: 0, entities: players.map(row), chat: [], endpoints: [], activity: [], signals: [] } as Snapshot, 3_600_000);
  ui.setManifest({ demo: { recorderId: A }, durationMs: 3_600_000 } as unknown as Manifest);
  ui.setPlayers({ players: Object.entries(NAMES).map(([steamId, name]) => ({ steamId, observations: [{ tMs: 0, name }] })) } as unknown as PlayerCatalog);
  show(600_000, [A, B]);
  let cursor = 600_000;
  const jumps = new Jumps(ui, {
    seek: (tMs, arrived) => { seeks.push(tMs); cursor = tMs; then = arrived; },
    cursorMs: () => cursor,
    pose: () => pose.now,
    setPose: ({ position, direction }) => { calls.push(`pose ${position.join()}`); pose.now = { position, direction: direction ?? pose.now.direction }; },
    now: () => clock.now,
  });
  ui.setCameraMode('eyes', A);
  return {
    ui, jumps, calls, seeks, pose, clock,
    arrive: (...players) => {
      show(cursor, players);
      const arrived = then;
      then = null;
      arrived?.();
    },
    message: () => slot.get().message?.text ?? null,
  };
}

// ---------------------- the stack ----------------------

test('the stack keeps the last ten jumps', () => {
  const stack = new JumpStack();
  for (let i = 0; i < 12; i++) stack.add({ tMs: i });
  assert.deepEqual(Array.from({ length: 11 }, () => stack.pop()?.tMs), [11, 10, 9, 8, 7, 6, 5, 4, 3, 2, undefined]);
});

test('small steps with less than 2 s between them are one jump', () => {
  const stack = new JumpStack();
  stack.step(100, 0);
  stack.step(200, 1900);
  stack.step(300, 3800);
  stack.step(400, 5800);
  assert.deepEqual([stack.pop()?.tMs, stack.pop()?.tMs, stack.pop()], [400, 100, null]);
  // A real jump between them starts anew.
  stack.step(500, 10_000);
  stack.add({ tMs: 600 });
  stack.step(700, 10_100);
  assert.deepEqual([stack.pop()?.tMs, stack.pop()?.tMs, stack.pop()?.tMs], [700, 600, 500]);
});

test('leaving the free camera and another player count, another view of the same player does not', () => {
  const eyes = { mode: 'eyes', targetSteamId: A } as const, free = { mode: 'free', targetSteamId: A } as const;
  assert.equal(changesCamera(eyes, { steamId: B }), true);
  assert.equal(changesCamera(eyes, { steamId: A, mode: 'follow' }), false);
  assert.equal(changesCamera(free, { steamId: A }), true);
  assert.equal(changesCamera(eyes, { steamId: A, mode: 'near' }), true);
  assert.equal(changesCamera(eyes, { pose: { position: [0, 0, 0] } }), true);
  assert.equal(changesCamera(eyes, { tMs: 5 }), false);
});

// ---------------------- jumps ----------------------

test('a jump shows the time first, and moves the camera only when its picture is there', () => {
  const { jumps, calls, seeks, arrive, message } = setup();
  jumps.go({ tMs: 1_000_000, steamId: C, message: 'here' });
  assert.deepEqual(seeks, [1_000_000]);
  assert.deepEqual(calls, []);
  // Dex is there at the target, although nobody saw him before the jump.
  arrive(A, C);
  assert.deepEqual(calls, ['eyes Dex'], 'in player view it is his view');
  assert.equal(message(), 'here');
});

test('from the free camera a jump to a player follows him', () => {
  const { ui, jumps, calls, arrive } = setup();
  ui.setCameraMode('free', null);
  jumps.go({ tMs: 5000, steamId: B });
  arrive(A, B);
  assert.deepEqual(calls, ['follow outcast']);
});

test('a player who is not there at the target: only the time, and a message', () => {
  const { jumps, calls, arrive, message } = setup();
  jumps.go({ tMs: 247_000, steamId: B, message: 'here' });
  arrive(A);
  assert.deepEqual(calls, []);
  assert.equal(message(), 'outcast is out of range at 4:07.');
  assert.equal(getSnapshot().mode, 'eyes');
});

test('flying away or a newer jump drops the camera of a waiting jump', () => {
  const { jumps, calls, seeks, arrive, message } = setup();
  jumps.go({ tMs: 1000, steamId: B, message: 'there' });
  jumps.keepCamera();
  arrive(A, B);
  assert.deepEqual(calls, []);
  assert.equal(message(), 'there');

  jumps.go({ tMs: 2000, steamId: B });
  jumps.go({ tMs: 3000 });
  arrive(A, B);
  assert.deepEqual(calls, []);
  assert.deepEqual(seeks, [1000, 2000, 3000]);

  jumps.go({ tMs: 4000, steamId: B });
  jumps.moved(4000, true);
  arrive(A, B);
  assert.deepEqual(calls, []);
});

// ---------------------- and back ----------------------

test('a jump in time brings back only the time', () => {
  const { jumps, calls, seeks, arrive, message } = setup();
  jumps.go({ tMs: 1_000_000 });
  arrive(A);
  jumps.back();
  arrive(A, B);
  assert.deepEqual(seeks, [1_000_000, 600_000]);
  assert.deepEqual(calls, []);
  assert.equal(message(), 'Back at 10:00.');
});

test('a jump in time to another player brings back both', () => {
  const { jumps, calls, arrive, message } = setup();
  jumps.go({ tMs: 1_000_000, steamId: B });
  arrive(A, B);
  jumps.back();
  arrive(A, B);
  assert.deepEqual(calls, ['eyes outcast', 'eyes Runner21']);
  assert.equal(message(), 'Back at 10:00.');
});

test('a jump of the camera brings back the spot and leaves the time alone', () => {
  const { ui, jumps, calls, seeks, pose, message } = setup();
  ui.setCameraMode('free', null);
  jumps.go({ steamId: B, mode: 'follow' });
  pose.now = { position: [9, 9, 9], direction: [1, 0, 0] };
  jumps.back();
  assert.deepEqual(calls, ['follow outcast', 'free', 'pose 1,2,3']);
  assert.deepEqual(pose.now, { position: [1, 2, 3], direction: [0, 0, 1] });
  assert.equal(getSnapshot().targetSteamId, A, 'V takes the player from before');
  assert.deepEqual(seeks, []);
  assert.equal(message(), 'Back at your last position.');
});

test('a jump from player to player brings back the player and his view', () => {
  const { jumps, calls, message } = setup();
  jumps.go({ steamId: B, mode: 'follow' });
  jumps.back();
  assert.deepEqual(calls, ['follow outcast', 'eyes Runner21']);
  assert.equal(message(), 'Back to Runner21.');
});

test('a place with a player: the camera turns there first, then it follows him', () => {
  const { jumps, calls, seeks, arrive, message } = setup();
  const pose: CameraPose = { position: [4, 5, 6], direction: [1, 0, 0] };
  jumps.go({ tMs: 900_000, steamId: B, mode: 'follow', pose });
  arrive(A, B);
  assert.deepEqual([calls, seeks], [['free', 'pose 4,5,6', 'follow outcast'], [900_000]]);
  jumps.back();
  arrive(A, B);
  assert.equal(calls.at(-1), 'eyes Runner21');
  assert.equal(message(), 'Back at 10:00.');
});

test('another view of the same player is no jump', () => {
  const { jumps, calls, message } = setup();
  jumps.go({ steamId: A, mode: 'follow' });
  jumps.go({ steamId: A });
  assert.deepEqual(calls, ['follow Runner21']);
  jumps.back();
  assert.equal(message(), 'Nothing to go back to.');
});

test('going back twice goes two jumps back, and another demo forgets them', () => {
  const { jumps, seeks, arrive, message } = setup();
  jumps.go({ tMs: 1000 });
  arrive(A);
  jumps.go({ tMs: 2000 });
  arrive(A);
  jumps.back();
  jumps.back();
  assert.deepEqual(seeks, [1000, 2000, 1000, 600_000]);
  jumps.go({ tMs: 3000 });
  jumps.clear();
  jumps.back();
  assert.equal(message(), 'Nothing to go back to.');
});

test('steps of the keys and a drag of the timeline go back together', () => {
  const { jumps, seeks, clock } = setup();
  jumps.moved(600_000, true);
  clock.now = 1500;
  jumps.go({ tMs: 700_000, joins: true });
  jumps.back();
  assert.equal(seeks.at(-1), 600_000);
});

test('the first jump that changed the camera says once how to go back', () => {
  const { jumps, message, arrive } = setup();
  jumps.go({ tMs: 1000 });
  arrive(A);
  assert.equal(message(), null, 'the time alone is no surprise');
  jumps.go({ steamId: B });
  assert.equal(message(), 'Backspace goes back.');
  clearMessage();
  jumps.go({ steamId: A });
  assert.equal(message(), null);

  forgetShown();
  update(s => { s.settings = { ...s.settings, hintLevel: 'off' }; });
  jumps.go({ steamId: B });
  assert.equal(message(), null);
});

test('times are said as the clock counts them', () => {
  const { jumps, arrive, message } = setup();
  update(s => { s.settings = { ...s.settings, seconds: true }; });
  const target: JumpTarget = { tMs: 5000 };
  jumps.go(target);
  arrive(A);
  jumps.back();
  arrive(A);
  assert.equal(message(), 'Back at 600s.');
});
