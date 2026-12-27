import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { LayerPlayer, Parameters, lineAt } from '../../src/scene/players/animator.ts';
import { ArmsPlayer, SprintPlayer } from '../../src/scene/players/arms.ts';
import { keepsPose } from '../../src/scene/players/figure.ts';
import { Directions, lineWeights, resolveMotion, wedgeWeights } from '../../src/scene/players/blendTree.ts';
import { FIGURE_LIMITS } from '../../src/scene/players/quality.ts';
import { Aim, Motion, POSE, Run, Sway, capacity, type Sample } from '../../src/scene/players/motion.ts';
import { Placed, Pose, chainOf, restPose, turnOf } from '../../src/scene/players/pose.ts';
import { parseClip, parsePart, type Arms, type Bone, type Clip, type Controller, type State } from '../../src/scene/players/rig.ts';
import type { Vec3 } from '../../src/replay/types.ts';

const near = (actual: number, expected: number, slack = 1e-4): void => { assert.ok(Math.abs(actual - expected) <= slack, `${actual} is not ${expected}`); };
const BONES: Bone[] = [
  { name: 'pelvis', parent: null, position: [0, 1, 0], rotation: [0, 0, 0, 1] },
  { name: 'spine1', parent: 0, position: [0, 0.5, 0], rotation: [0, 0, 0, 1] },
  { name: 'head', parent: 1, position: [0, 0.5, 0], rotation: [0, 0, 0, 1] },
];
const HALF = Math.SQRT1_2;

/** The spine goes from straight to a quarter turn to the left. */
const TURN: Clip = { duration: 1, frames: 2, looped: false, steps: [], tracks: [{ bone: 1, rotation: true, keys: 2, first: 0 }], values: new Float32Array([0, 0, 0, 1, 0, HALF, 0, HALF]) };

test('shares of a line add up between two neighbours and end at the outer ones', () => {
  assert.deepEqual(lineWeights([0, 1, 3], 2, []), [0, 0.5, 0.5]);
  assert.deepEqual(lineWeights([0, 1, 3], -4, []), [1, 0, 0]);
  assert.deepEqual(lineWeights([0, 1, 3], 9, []), [0, 0, 1]);
});

test('steps between two directions show both, and a step in one direction shows it alone', () => {
  const tree = new Directions([[0, 0], [1, 0], [0, 1], [-1, 0], [0, -1]]);
  assert.deepEqual(tree.weights(0, 1, []), [0, 0, 1, 0, 0]);
  assert.deepEqual(tree.weights(0, 0, []), [1, 0, 0, 0, 0]);
  const mixed = tree.weights(0.7, 0.7, []);
  near(mixed[1], mixed[2]);
  assert.ok(mixed[1] > 0.4);
  near(mixed.reduce((sum, weight) => sum + weight, 0), 1);
});

test('one movement in two places of a tree counts once', () => {
  const child = (threshold: number) => ({ at: [0, 0] as const, threshold, motion: { clip: 'a' } });
  const leaves = resolveMotion({ kind: 0, x: 'speed', y: '', children: [child(0), child(1)] }, new Map([['speed', 0.5]]), clip => `${clip}!`);
  assert.deepEqual(leaves, [{ clip: 'a!', weight: 1 }]);
});

test('a direction between two steps shows only these and the one in the middle', () => {
  const at = [[0, 0], [1, 0], [0, 1], [-1, 0], [0, -1]] as const;
  assert.deepEqual(wedgeWeights(at, 0, 0, []), [1, 0, 0, 0, 0]);
  wedgeWeights(at, 0.25, 0.5, []).forEach((weight, i) => { near(weight, [0.25, 0.25, 0.5, 0, 0][i]); });
  wedgeWeights(at, 3, 3, []).forEach((weight, i) => { near(weight, [0, 0.5, 0.5, 0, 0][i]); });
});

test('a pose carries a turn to the bones above and back into the rest', () => {
  const rest = restPose(BONES), pose = new Pose(3), placed = new Placed(3), still = new Placed(3);
  still.place(BONES, rest);
  pose.clear();
  pose.add({ ...TURN, values: new Float32Array([0, 0, 0, 1, HALF, 0, 0, HALF]) }, 1, 1);
  pose.finish(rest);
  placed.place(BONES, pose);
  // A quarter turn around the right axis tips the head forwards.
  near(placed.position[7], 1.5);
  near(placed.position[8], 0.5);
  const out = new Float32Array(36);
  placed.matrices(still, out);
  const head = [0, 2, 0, 1];
  const moved = [0, 1, 2].map(row => head.reduce((sum, value, column) => sum + out[24 + row * 4 + column] * value, 0));
  [0, 1.5, 0.5].forEach((value, i) => { near(moved[i], value); });
});

const state = (name: string, transitions: State['transitions'] = [], clip = name): State => ({ name, machine: 1, speed: 1, speedBy: null, timeBy: null, motion: { clip }, transitions });
const go = (to: number, parameter: string, mode: number, duration: number, after: number | null = null): State['transitions'][number] =>
  ({ state: to, machine: null, exit: false, duration, fixed: true, offset: 0, after, toSelf: true, cutBy: 0, conditions: parameter ? [{ parameter, mode, value: 0 }] : [] });
const CONTROLLER: Controller = {
  parameters: [{ name: 'run', kind: 4, value: 0 }, { name: 'attack', kind: 9, value: 0 }],
  layers: [{ name: 'Body', mask: null, machine: 1 }],
  machines: { 1: { name: 'Body', start: 10, states: [10, 11, 12], machines: [], any: [go(12, 'attack', 1, 0)] } },
  states: { 10: state('idle', [go(11, 'run', 1, 0.2)]), 11: state('run', [go(10, 'run', 2, 0.2)]), 12: state('attack', [{ ...go(0, '', 1, 0.1, 0.9), state: null, exit: true }]) },
};
const clips = (name: string): Clip | undefined => name === 'idle' || name === 'run' || name === 'attack' ? TURN : undefined;

test('a state changes by its conditions, and a trigger starts a movement once', () => {
  const parameters = new Parameters(CONTROLLER);
  const layer = new LayerPlayer(CONTROLLER, CONTROLLER.layers[0], 3, clips);
  layer.update(0.1, parameters);
  assert.equal(layer.state, 'idle');
  parameters.set('run', true);
  layer.update(0.1, parameters);
  assert.equal(layer.state, 'run');
  layer.update(0.1, parameters);
  parameters.fire('attack');
  layer.update(0.1, parameters);
  assert.equal(layer.state, 'attack');
  assert.equal(parameters.get('attack'), 0);
  parameters.set('run', false);
  for (let i = 0; i < 10; i++) layer.update(0.1, parameters);
  assert.equal(layer.state, 'idle');
});

test('a transition runs to its end before another begins, unless it says otherwise', () => {
  const run = (cutBy: number): string => {
    const fade = { ...go(11, 'run', 1, 0.4), cutBy };
    const controller: Controller = { ...CONTROLLER, states: { ...CONTROLLER.states, 10: state('idle', [fade]) } };
    const parameters = new Parameters(controller), layer = new LayerPlayer(controller, controller.layers[0], 3, clips);
    parameters.set('run', true);
    layer.update(0.1, parameters);
    parameters.fire('attack');
    layer.update(0.1, parameters);
    const early = layer.state;
    // The trigger waits for the end of the fade.
    for (let i = 0; i < 4; i++) { layer.update(0.1, parameters); parameters.pass(0.1); }
    assert.equal(layer.state, 'attack');
    return early;
  };
  assert.equal(run(0), 'run');
  assert.equal(run(2), 'attack');
});

test('a trigger that nothing takes goes after a while', () => {
  const parameters = new Parameters(CONTROLLER);
  parameters.fire('attack');
  parameters.pass(0.3);
  assert.equal(parameters.get('attack'), 1);
  parameters.pass(0.3);
  assert.equal(parameters.get('attack'), 0);
});

test('a movement tells of each foot once, a little early', () => {
  const parameters = new Parameters(CONTROLLER);
  const layer = new LayerPlayer(CONTROLLER, CONTROLLER.layers[0], 3, () => ({ ...TURN, steps: [[0.25, false], [0.75, true]] }));
  const told: number[] = [];
  let now = 0;
  for (let i = 0; i < 400; i++) {
    const seconds = 0.005 + (i % 7) * 0.003;
    now += seconds;
    layer.update(seconds, parameters);
    layer.steps(0.03, (right, ago) => { told.push(right ? -(now - ago) : now - ago); });
  }
  // One round of the movement takes a second.
  assert.ok(told.length >= 10);
  told.forEach((at, i) => { near(Math.abs(at), 0.25 + i * 0.5 - 0.03, 1e-6); assert.equal(at > 0, i % 2 === 0); });
});

test('a layer leaves out bones that another one covers', () => {
  const parameters = new Parameters(CONTROLLER), rest = restPose(BONES), pose = new Pose(BONES.length);
  const layer = new LayerPlayer(CONTROLLER, CONTROLLER.layers[0], BONES.length, clips);
  layer.update(0.5, parameters);
  layer.sample(pose, rest);
  assert.ok(pose.rotation[5] > 0.3);
  layer.sample(pose, rest, new Uint8Array([1, 0, 1]));
  assert.deepEqual([...pose.rotation.subarray(4, 8)], [0, 0, 0, 1]);
});

test('a fade shows both states by their shares', () => {
  const parameters = new Parameters(CONTROLLER);
  const layer = new LayerPlayer(CONTROLLER, CONTROLLER.layers[0], 3, name => name === 'run' ? { ...TURN, tracks: [{ ...TURN.tracks[0], keys: 1, first: 4 }] } : { ...TURN, tracks: [{ ...TURN.tracks[0], keys: 1 }] });
  layer.update(0.01, parameters);
  parameters.set('run', true);
  layer.update(0.1, parameters);
  const pose = new Pose(3);
  assert.equal(layer.sample(pose, restPose(BONES)), true);
  near(2 * Math.asin(pose.rotation[5]) * 180 / Math.PI, 45, 0.5);
  assert.equal(new LayerPlayer(CONTROLLER, CONTROLLER.layers[0], 3, () => undefined).sample(pose, restPose(BONES)), false);
});

/** A state machine for the arms of a tool: it holds, and an attack takes both arms. */
const ARMS: Arms = {
  controller: {
    parameters: [{ name: 'Attack', kind: 9, value: 0 }, { name: 'BothArmsLayerWeight', kind: 1, value: 0 }],
    layers: [{ name: 'Arms', mask: null, machine: 1 }],
    machines: { 1: { name: 'Arms', start: 1, states: [1, 2], machines: [], any: [go(2, 'Attack', 1, 0)] } },
    states: { 1: state('Idle'), 2: { ...state('Attack', [go(1, '', 1, 0, 1)]), drives: [{ parameter: 'BothArmsLayerWeight', line: [1, 1] }] } },
  },
  clips: {}, bones: [1], both: [2], firm: null, grip: null, fadeIn: 0.1, fadeOut: 0.1, yields: true, bySpeed: [1, 0.8], cap: 2, lookSpeed: null, trigger: null,
};
const turned = (degrees: number): Clip => {
  const half = degrees * Math.PI / 360, one = [0, Math.sin(half), 0, Math.cos(half)];
  return { ...TURN, tracks: [1, 2].map(bone => ({ bone, rotation: true, keys: 1, first: 0 })), values: new Float32Array(one) };
};
const degreesOf = (pose: Pose, bone: number): number => 2 * Math.asin(pose.rotation[bone * 4 + 1]) * 180 / Math.PI;

test('a tool leaves a share of the arm to a runner, and an attack takes both arms', () => {
  const arms = new ArmsPlayer(ARMS, 3, name => name === 'Idle' ? turned(50) : turned(90));
  const rest = restPose(BONES), scratch = new Pose(3);
  const show = (pace: number): Pose => { const pose = restPose(BONES); arms.apply(pose, scratch, rest, pace); return pose; };
  arms.update(0.1, false, false);
  near(degreesOf(show(0), 1), 50, 0.1);
  near(degreesOf(show(6), 1), 40, 0.5);
  near(degreesOf(show(0), 2), 0);
  arms.signal(0);
  arms.update(0.1, false, false);
  arms.update(0.1, false, false);
  near(degreesOf(show(0), 2), 90, 0.1);
  // An emote takes the arms.
  arms.update(0.1, false, true);
  assert.deepEqual(arms.apply(restPose(BONES), scratch, rest, 0), [0, 0]);
});

test('a long weapon goes to its pose only in a fast run', () => {
  const sprint = new SprintPlayer({ clip: 'pose', bones: [1], line: [0, 0, 1], speed: 6, rate: 4 }, 3, () => turned(60));
  const rest = restPose(BONES);
  const at = (pace: number, seconds: number): number => { sprint.update(seconds, pace); const pose = restPose(BONES); sprint.apply(pose, rest, sprint.weight); return degreesOf(pose, 1); };
  near(at(3, 0), 0);
  // It follows the speed, and does not jump.
  const early = at(6, 0.1);
  assert.ok(early > 5 && early < 40, String(early));
  near(at(6, 5), 60, 0.1);
});

test('a line gives the values between its steps', () => {
  assert.deepEqual([-1, 0.25, 0.75, 2].map(at => lineAt([0, 1, 3], at)), [0, 0.5, 2, 3]);
});

test('the turn of one bone alone is the same as with all others', () => {
  const pose = restPose(BONES), placed = new Placed(3), twists = [{ bone: 1, yaw: 0.4, pitch: -0.3 }, { bone: 2, yaw: -0.2, pitch: 0.5 }];
  pose.rotation.set([HALF, 0, 0, HALF], 4);
  placed.place(BONES, pose, twists);
  const { x, y, z, w } = turnOf(chainOf(BONES, 2), pose, twists, new THREE.Quaternion());
  [x, y, z, w].forEach((value, i) => { near(value, placed.rotation[8 + i], 1e-6); });
});

test('a runner near the speed of the running pose does not go back and forth', () => {
  const run = new Run();
  near(run.update(3, 0, true), 3);
  near(run.update(5.5, 0.05, false), 5.16);
  for (let i = 0; i < 20; i++) run.update(i % 2 ? 4.9 : 5.5, 0.05, false);
  near(run.share, 1);
  near(run.update(4, 0.05, false), 5.34);
  for (let i = 0; i < 6; i++) run.update(4, 0.05, false);
  near(run.update(4, 0.05, false), 4);
  // A fall keeps its speed.
  near(run.update(12, 1, false), 12);
});

test('arms hang behind a body that rises, and come back to it', () => {
  const sway = new Sway();
  assert.equal(sway.update(1, 1 / 60), 0);
  let most = 0;
  for (let i = 1; i <= 6; i++) most = Math.max(most, sway.update(1 + i * 0.02, 1 / 60));
  assert.ok(most > 0.01 && most < 0.2, String(most));
  for (let i = 0; i < 60; i++) sway.update(1.12, 1 / 60);
  near(sway.update(1.12, 1 / 60), 0, 1e-3);
  // Another place in the replay is no movement.
  assert.equal(sway.update(5, Infinity), 0);
});

const sample = (feet: Vec3, yaw: number, change: Partial<Sample> = {}): Sample => ({ feet, look: [Math.sin(yaw), 0, Math.cos(yaw)], platform: null, run: null, flags: POSE.onGround, ...change });

test('speed splits into forwards and to the right of the player', () => {
  const motion = new Motion();
  assert.equal(motion.update(sample([0, 0, 0], 0), 0), true);
  // The renderer mirrors x: the right hand of a player who looks along z is at -x.
  for (let i = 1; i <= 60; i++) motion.update(sample([-i * 0.05, 0, i * 0.05], 0), 1 / 60);
  near(motion.forward, 3, 0.01);
  near(motion.right, 3, 0.01);
  motion.reset();
  motion.update(sample([0, 0, 0], 0), 0);
  for (let i = 1; i <= 60; i++) motion.update(sample([0, 0, i * 0.1], 0, { platform: [0, 0, 6] }), 1 / 60);
  near(motion.pace, 0, 0.01);
});

test('a known run keeps the stride even while the way swings', () => {
  const motion = new Motion(), run: Vec3 = [0, 0, 5.5];
  motion.update(sample([0, 0, 0], 0, { run }), 0);
  near(motion.forward, 5.5);
  let place = 0;
  for (let i = 1; i <= 60; i++) {
    motion.update(sample([0, 0, place += i % 12 < 6 ? 0.05 : 0.13], 0, { run }), 1 / 60);
    near(motion.pace, 5.5);
  }
  for (let i = 0; i < 60; i++) motion.update(sample([0, 0, place], 0), 1 / 60);
  near(motion.pace, 0, 0.05);
});

test('the legs wait for a small turn of the view, then follow a large one all the way', () => {
  const motion = new Motion();
  motion.update(sample([0, 0, 0], 0), 0);
  for (let i = 0; i < 60; i++) motion.update(sample([0, 0, 0], 0.15), 1 / 60);
  assert.equal(motion.body, 0);
  let turned = false;
  for (let i = 0; i < 180; i++) { motion.update(sample([0, 0, 0], 1.6), 1 / 60); turned ||= motion.turning; }
  assert.equal(turned, true);
  // To the left of the player.
  assert.ok(motion.turnAngle < 0);
  near(motion.body, 1.6, 0.25);
});

test('a jump to another place begins again without a step', () => {
  const motion = new Motion();
  motion.update(sample([0, 0, 0], 0), 0);
  assert.equal(motion.update(sample([500, 0, 0], 1), 1 / 60), true);
  assert.equal(motion.pace, 0);
  near(motion.body, 1);
});

test('armed players turn the upper body all the way, others mostly the head', () => {
  const aim = new Aim(BONES);
  const sum = (): number => aim.twists.reduce((total, { yaw }) => total + yaw, 0);
  aim.set(0.6, 0.3, 1);
  near(sum(), 0.6);
  near(aim.twists[0].yaw, 0.6);
  near(aim.twists.reduce((total, { pitch }) => total + pitch, 0), -0.3);
  aim.set(0.2, 0, 0);
  near(aim.twists[0].yaw, 0);
  near(sum(), 0.2);
  // A large turn needs the chest as well, up to a limit.
  aim.follow(0.2, Infinity);
  aim.set(0.2, 0, 0);
  near(aim.twists[0].yaw, 0);
  assert.equal(capacity({ onset: 10, gain: 1, max: 20, time: 0 }, 10), 0);
  assert.ok(capacity({ onset: 10, gain: 1, max: 20, time: 0 }, 180) < 20);
  // The head stays on the target when the body makes up for the direction of a weapon.
  aim.set(0, 0, 1, 0.4);
  near(aim.twists[0].yaw, 0.4);
  near(sum(), 0);
});

function file(magic: string, record: unknown, data: Uint8Array): ArrayBuffer {
  let text = JSON.stringify(record);
  text = text.padEnd(Math.ceil(text.length / 4) * 4);
  const out = new Uint8Array(16 + text.length + data.byteLength);
  out.set(new TextEncoder().encode(magic));
  new DataView(out.buffer).setUint32(4, 1, true);
  new DataView(out.buffer).setUint32(8, text.length, true);
  out.set(new TextEncoder().encode(text), 16);
  out.set(data, 16 + text.length);
  return out.buffer;
}

test('files of the launcher are read, and damaged ones are refused', () => {
  const clip = { duration: 1, frames: 2, looped: false, steps: [], tracks: TURN.tracks };
  const good = file('RDPC', clip, new Uint8Array(TURN.values.buffer.slice(0)));
  assert.deepEqual([...parseClip(good).values], [...TURN.values]);
  assert.throws(() => parseClip(file('RDPC', clip, new Uint8Array(8))), /invalid player movement/);
  assert.throws(() => parseClip(file('RDPS', clip, new Uint8Array(32))), /invalid player movement/);
  assert.throws(() => parsePart(file('RDPS', { materials: [], levels: [] }, new Uint8Array(0))), /invalid player mesh/);
  assert.throws(() => parsePart(new ArrayBuffer(4)), /invalid player mesh/);
});

test('a small figure keeps its pose while its limbs hardly move on the screen', () => {
  const limits = { smooth: 110, jump: 4 };
  const frames = (pixels: number, speed: number, hz: number, more = limits): number => { let n = 1; while (keepsPose(n, (n + 1) / hz, speed, pixels, more)) n++; return n; };
  assert.equal(frames(200, 0, 60), 1);
  assert.equal(frames(80, 6, 60), 1);
  assert.equal(frames(30, 6, 60), 2);
  assert.equal(frames(80, 6, 240), 3);
  assert.equal(frames(80, 0.5, 60), 4);
  // A pose of unknown age is made at once.
  assert.equal(keepsPose(1, Infinity, 0.5, 12, limits), false);
  // A player next to the camera moves in every picture of a common screen, and a fast screen
  // shows each pose twice at most.
  assert.equal(frames(1000, 6, 60, FIGURE_LIMITS.high), 1);
  assert.equal(frames(1000, 6, 144, FIGURE_LIMITS.high), 1);
  assert.equal(frames(1000, 6, 240, FIGURE_LIMITS.high), 1);
});
