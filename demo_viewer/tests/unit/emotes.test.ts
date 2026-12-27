import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EmotePlayer, type Emote } from '../../src/scene/players/emotes.ts';
import { Pose } from '../../src/scene/players/pose.ts';
import type { Clip, Controller, Gesture, Rig, State } from '../../src/scene/players/rig.ts';

/** A movement of one second or more that carries the only bone from 0 to 1 metre. */
const line = (duration: number, looped = false): Clip => ({ duration, frames: 2, looped, steps: [], tracks: [{ bone: 0, rotation: false, keys: 2, first: 0 }], values: new Float32Array([0, 0, 0, 1, 0, 0]) });
/** One that holds the bone at a place. */
const still = (x: number): Clip => ({ ...line(1), values: new Float32Array([x, 0, 0, x, 0, 0]) });
const CLIPS: Record<string, Clip> = { idle: still(0), wave: line(3), dance: line(4, true), up: still(5), held: still(6), down: still(7), wait: still(8), rock: still(9), paper: still(10) };
const state = (name: string, machine: number, transitions: State['transitions'] = []): State => ({ name, machine, speed: 1, speedBy: null, timeBy: null, motion: { clip: name }, transitions });
const go = (to: number, after: number | null, conditions: State['transitions'][number]['conditions'] = []): State['transitions'][number] => ({ state: to, machine: null, exit: false, duration: 0, fixed: true, offset: 0, after, toSelf: false, cutBy: 0, conditions });
const picked = (hand: number): State['transitions'][number] => go(5 + hand, null, [{ parameter: 'rps_madeSelection', mode: 1, value: 0 }, { parameter: 'rps_selection', mode: 6, value: hand }]);
const controller: Controller = {
  parameters: [{ name: 'endGestureLoop', kind: 9, value: 0 }, { name: 'rps_madeSelection', kind: 9, value: 0 }, { name: 'rps_selection', kind: 3, value: 0 }, { name: 'rps_win', kind: 3, value: 0 }],
  layers: [{ name: 'PlayerGestureUpperBody', mask: [0], machine: 1 }, { name: 'PlayerGestureFullBody', mask: null, machine: 2 }],
  machines: { 1: { name: 'upper', start: 0, states: [0, 1, 2, 3, 4, 5, 6, 7], machines: [], any: [] }, 2: { name: 'full', start: 8, states: [8, 9], machines: [], any: [] } },
  states: {
    0: state('idle', 1), 1: state('wave', 1), 2: state('up', 1, [go(3, 1)]), 3: state('held', 1, [go(7, null, [{ parameter: 'endGestureLoop', mode: 1, value: 0 }])]),
    4: state('wait', 1, [picked(0), picked(1)]), 5: state('rock', 1), 6: state('paper', 1), 7: state('down', 1), 8: state('idle', 2), 9: state('dance', 2),
  },
};
const gesture = (name: string, change: Partial<Gesture> = {}): Gesture => ({ state: name, full: false, looped: false, seconds: 3, hidesHeld: true, turns: true, ...change });
const rig: Rig = {
  bones: [{ name: 'root', parent: null, position: [0, 0, 0], rotation: [0, 0, 0, 1] }], controller, unarmed: {}, sleeping: {}, wounded: {},
  gestures: { 1: gesture('wave'), 2: gesture('dance', { full: true, looped: true, hidesHeld: false, turns: false }), 3: gesture('up', { looped: true }), 4: gesture('wait', { looped: true }) },
};
const rest = new Pose(1);
rest.rotation[3] = 1;

function player(clips: (name: string) => Clip | undefined = name => CLIPS[name]): { emotes: EmotePlayer; place: () => number; to: (tMs: number, emote: Emote | null, jumped?: boolean) => void } {
  const emotes = new EmotePlayer(rig, 1, clips);
  let now = 0;
  return {
    emotes,
    /** Where the bone is that the other movements hold at 20 metres. */
    place: () => {
      const pose = new Pose(1);
      pose.copy(rest);
      pose.position[0] = 20;
      emotes.apply(pose, new Pose(1), rest);
      return pose.position[0];
    },
    to: (tMs, emote, jumped = false) => {
      // The pictures between two moments, as a replay shows them.
      if (!jumped) while (tMs - now > 16) { now += 16; emotes.follow(emote, now, 0.016, false); }
      emotes.follow(emote, tMs, (tMs - now) / 1000, jumped);
      now = tMs;
    },
  };
}
const near = (actual: number, expected: number, slack = 0.01): void => { assert.ok(Math.abs(actual - expected) <= slack, `${actual} is not ${expected}`); };

test('an emote covers the other movements, hides the weapon, and ends by itself', () => {
  const { emotes, place, to } = player(), wave = { id: 1, startMs: 1_000 };
  to(1_000, null);
  assert.deepEqual([emotes.active, emotes.hidesHeld, emotes.turns, place()], [false, false, 1, 20]);
  to(1_008, wave);
  assert.equal(emotes.hidesHeld, true);
  assert.ok(place() > 15, 'it does not cover them at once');
  to(2_500, wave);
  near(place(), 0.5);
  to(3_990, wave);
  near(place(), 1);
  assert.equal(emotes.hidesHeld, true);
  to(4_001, wave);
  assert.equal(emotes.hidesHeld, false, 'the replay still names the emote, but it is over');
  to(4_120, wave);
  assert.ok(place() > 5 && place() < 15, 'it fades');
  to(4_400, wave);
  assert.deepEqual([emotes.active, place()], [false, 20]);
});

test('the same emote again begins at its start', () => {
  const { place, to } = player();
  to(2_000, { id: 1, startMs: 0 });
  near(place(), 2 / 3);
  to(2_900, { id: 1, startMs: 2_000 });
  near(place(), 0.3);
});

test('a jump into an emote shows the middle of its movement at once', () => {
  const { emotes, place, to } = player(), dance = { id: 2, startMs: 1_000 };
  to(100_000, dance, true);
  near(place(), 0.75);
  assert.deepEqual([emotes.hidesHeld, emotes.turns], [false, 0]);
  to(101_000, { id: 1, startMs: 100_000 }, true);
  near(place(), 1 / 3);
  // A wave that is long over shows nothing.
  to(200_000, { id: 1, startMs: 100_000 }, true);
  assert.equal(emotes.active, false);
  to(3_000, dance, true);
  near(place(), 0.5);
  to(500, null, true);
  assert.deepEqual([emotes.active, place()], [false, 20]);
});

test('a loop goes on until the game cancels it', () => {
  const { emotes, place, to } = player(), dance = { id: 2, startMs: 0 };
  to(61_000, dance);
  near(place(), 0.25);
  to(61_010, null);
  to(61_600, null);
  assert.deepEqual([emotes.active, emotes.turns, place()], [false, 1, 20]);
});

test('hands that were raised come down with their own movement', () => {
  const { emotes, place, to } = player(), surrender = { id: 3, startMs: 0 };
  to(700, surrender);
  near(place(), 5);
  to(5_000, surrender);
  near(place(), 6);
  to(5_010, null);
  assert.equal(emotes.hidesHeld, false);
  to(5_500, null);
  near(place(), 7);
  to(6_100, null);
  assert.equal(emotes.active, false);
  to(9_000, surrender, true);
  near(place(), 6);
});

test('a game of rock, paper, scissors shows the hand at its moment', () => {
  const game = { id: 4, startMs: 0 }, decided = { ...game, rps: { tMs: 5_000, hand: 1, outcome: 0 } };
  const { place, to } = player();
  to(4_900, game);
  near(place(), 8);
  to(5_100, decided);
  near(place(), 10);
  to(6_000, decided, true);
  near(place(), 10);
});

test('an emote waits for its movement and then catches up, and an unknown one shows nothing', () => {
  let here = false;
  const { emotes, place, to } = player(name => here ? CLIPS[name] : undefined), wave = { id: 1, startMs: 0 };
  to(1_000, wave);
  assert.equal(place(), 20);
  here = true;
  emotes.loaded(1_000);
  near(place(), 1 / 3);
  const other = player();
  other.to(1_000, { id: 99, startMs: 0 });
  assert.equal(other.emotes.active, false);
});
