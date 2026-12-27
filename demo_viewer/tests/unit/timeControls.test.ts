import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Jumps } from '../../src/state/jump.ts';
import { nextSpeed, SPEED_PRESETS } from '../../src/state/playback.ts';
import { ReplayUI } from '../../src/state/replayUi.ts';
import { DemoTime } from '../../src/state/timeControls.ts';
import { delta, makeEnv, openAndReady, snapshot, type Env, type FakeClient } from './controllerEnv.ts';

const DURATION = 60_000;

interface Setup {
  env: Env;
  client: FakeClient;
  time: DemoTime;
  said: string[];
  /** The worker answers the newest request. */
  answer(): void;
  /** Go to a time and be there. */
  at(tMs: number): void;
  /** One picture `ms` later. */
  run(ms: number): void;
  now(): number;
}

async function setup(): Promise<Setup> {
  const env = makeEnv();
  const client = await openAndReady(env, 'demo.dem', DURATION);
  const said: string[] = [];
  const jumps = new Jumps(new ReplayUI(), {
    seek: (tMs, then) => env.controller.seek(tMs, then), cursorMs: () => env.controller.cursorMs, now: () => env.time,
    pose: () => ({ position: [0, 0, 0], direction: [0, 0, 1] }), setPose: () => {},
  });
  const time = new DemoTime(env.controller, jumps, text => { said.push(text); });
  const answer = (): void => {
    const { pendingKind, lastTarget } = env.state;
    if (pendingKind === 'seek') client.emit({ type: 'snapshot', snapshot: snapshot(lastTarget) });
    else if (pendingKind === 'advance') client.emit({ type: 'advance', delta: delta(lastTarget) });
    env.controller.frame(env.time);
  };
  return {
    env, client, time, said, answer,
    at: tMs => { env.controller.seek(tMs); answer(); },
    run: ms => { env.time += ms; env.controller.frame(env.time); answer(); },
    now: () => env.controller.cursorMs,
  };
}

// ---------------------- Space ----------------------

test('Space during a jump only decides if it plays afterwards', async () => {
  const { env, client, time, answer, at } = await setup();
  at(10_000);
  env.controller.seek(20_000);
  time.togglePlay();
  time.togglePlay();
  time.togglePlay();
  assert.deepEqual(client.seeks, [10_000, 20_000], 'the jump is not cancelled and not repeated');
  answer();
  assert.equal(env.state.phase, 'playing');
  assert.equal(env.state.anchorReplay, 20_000, 'it plays from the target');
});

test('Space during a jump from the end of the demo plays from the target, not from 0:00', async () => {
  const { env, client, time, answer, at } = await setup();
  at(DURATION);
  assert.equal(env.state.phase, 'ended');
  time.skip(-5000);
  time.togglePlay();
  assert.deepEqual(client.seeks, [DURATION, 55_000]);
  answer();
  assert.equal(env.state.phase, 'playing');
  assert.equal(env.state.anchorReplay, 55_000);
});

test('Space at the end plays again from the start', async () => {
  const { env, client, time, at } = await setup();
  at(DURATION);
  time.togglePlay();
  assert.equal(client.seeks.at(-1), 0);
  assert.equal(env.state.playing, true);
});

// ---------------------- steps ----------------------

test('the arrows go 5 s, and J and L 10 s, up to the ends of the demo', async () => {
  const { client, time, answer, at } = await setup();
  at(20_000);
  for (const ms of [5000, -5000, 10_000, -10_000, -30_000]) { time.skip(ms); answer(); }
  assert.deepEqual(client.seeks.slice(1), [25_000, 20_000, 30_000, 20_000, 0]);
  time.skip(-5000);
  assert.equal(client.seeks.length, 6, 'nothing before the start');
});

test(', and . also go one frame while it plays, and it stops there', async () => {
  for (const direction of [1, -1] as const) {
    const { env, time, answer, at, now } = await setup();
    at(20_000);
    env.controller.resume();
    time.step(direction);
    answer();
    assert.equal(now(), 20_000 + direction * 33);
    assert.equal(env.state.phase, 'paused');
    time.step(direction);
    answer();
    assert.equal(now(), 20_000 + direction * 66);
  }
});

test('. advances one frame and never seeks, and , seeks one frame back', async () => {
  const { env, client, time, answer, at, now } = await setup();
  at(20_000);
  time.step(1);
  assert.equal(env.state.pendingKind, 'advance');
  answer();
  assert.equal(now(), 20_033);
  assert.equal(env.state.phase, 'paused');
  time.step(-1);
  assert.equal(env.state.pendingKind, 'seek');
  answer();
  assert.equal(now(), 20_000);
  assert.deepEqual(client.advances.map(request => request.tMs), [20_033]);
  assert.deepEqual(client.seeks.slice(1), [20_000]);
});

test('a held key sends the next step only when no request is pending', async () => {
  const { client, time, answer, at } = await setup();
  at(20_000);
  time.step(1);
  time.step(1, true);
  time.step(1, true);
  assert.equal(client.advances.length, 1);
  answer();
  time.step(1, true);
  assert.deepEqual(client.advances.map(request => request.tMs), [20_033, 20_066]);
  // Also when the pending request is of another kind.
  time.skip(5000, true);
  time.step(-1, true);
  assert.equal(client.seeks.length, 1);
});

test('a fresh press during a pending step counts from its target, so no press is lost', async () => {
  const { client, time, at } = await setup();
  at(20_000);
  time.step(1);
  time.step(1);
  time.step(1);
  assert.deepEqual(client.advances.map(request => request.tMs), [20_033, 20_066, 20_099]);
  time.step(-1);
  assert.equal(client.seeks.at(-1), 20_066);
  time.skip(5000);
  time.skip(5000);
  assert.deepEqual(client.seeks.slice(-2), [25_066, 30_066]);
});

test('Home and End go to the ends', async () => {
  const { env, client, time, answer, at } = await setup();
  at(20_000);
  time.toEnd();
  answer();
  assert.equal(env.state.phase, 'ended');
  time.toStart();
  answer();
  assert.equal(env.state.phase, 'paused');
  assert.deepEqual(client.seeks.slice(1), [DURATION, 0]);
});

// ---------------------- speed ----------------------

test('the keys walk through the usual speeds and stop at 4x', async () => {
  const { env, time, said } = await setup();
  const seen: number[] = [];
  for (let i = 0; i < 6; i++) { time.slower(); seen.push(env.state.speed); }
  assert.deepEqual(seen, [0.5, 0.25, 0.1, 0.05, 0.05, 0.05]);
  assert.equal(said[0], 'Speed 0.5x');
  for (let i = 0; i < 7; i++) time.faster();
  assert.equal(env.state.speed, 4);
  assert.equal(said.at(-2), 'Speed 4x');
  assert.equal(said.at(-1), 'Speed 4x. Faster in the speed menu.');
});

test('faster speeds are only in the menu, and down goes from there to 4x', async () => {
  const { env, time } = await setup();
  for (const speed of [10, 50, 100]) {
    time.setSpeed(speed);
    assert.equal(env.state.speed, speed);
    time.faster();
    assert.equal(env.state.speed, speed);
    time.slower();
    assert.equal(env.state.speed, 4);
  }
  assert.deepEqual(SPEED_PRESETS, [0.05, 0.1, 0.25, 0.5, 1, 2, 4, 10, 50, 100]);
  assert.equal(nextSpeed(4, 1), 4);
});

// ---------------------- slow replay ----------------------

test('R plays the last 5 s at 0.25x, and then the old speed goes on', async () => {
  const { env, client, time, said, answer, at, run, now } = await setup();
  time.setSpeed(2);
  at(20_000);
  env.controller.resume();
  time.replaySlowly();
  assert.equal(client.seeks.at(-1), 15_000);
  assert.deepEqual(said, ['Last 5 s slowly. ↑ ends it.']);
  answer();
  assert.equal(env.state.speed, 0.25);
  assert.equal(env.view.slowReplay, true);
  run(1000);
  assert.equal(now(), 15_250);
  run(19_500);
  assert.equal(now(), 20_000, 'it ends exactly at the moment of the press');
  assert.equal(env.state.speed, 2);
  assert.equal(env.view.slowReplay, false);
  assert.equal(env.state.phase, 'playing');
  run(100);
  assert.equal(now(), 20_200);
});

test('R on pause pauses again at its moment', async () => {
  const { env, time, answer, at, run, now } = await setup();
  at(20_000);
  time.replaySlowly();
  answer();
  assert.equal(env.state.phase, 'playing');
  run(30_000);
  assert.equal(now(), 20_000);
  assert.equal(env.state.phase, 'paused');
  assert.equal(env.state.speed, 1);
});

test('R at the end of the demo ends there again, and R near the start begins at 0:00', async () => {
  const { env, client, time, answer, at, run } = await setup();
  time.replaySlowly();
  assert.deepEqual(client.seeks, [], 'nothing before the start');
  at(DURATION);
  time.replaySlowly();
  answer();
  run(30_000);
  assert.equal(env.state.phase, 'ended');
  at(3000);
  time.replaySlowly();
  assert.equal(client.seeks.at(-1), 0);
});

test('R again plays the same 5 s from their start', async () => {
  const { env, client, time, answer, at, run, now } = await setup();
  time.setSpeed(2);
  at(20_000);
  time.replaySlowly();
  answer();
  run(4000);
  assert.equal(now(), 16_000);
  time.replaySlowly();
  assert.equal(client.seeks.at(-1), 15_000);
  answer();
  run(30_000);
  assert.equal(now(), 20_000);
  assert.equal(env.state.speed, 2);
  assert.equal(env.state.phase, 'paused');
});

/** Moment of the picture, which is a little behind the rows while a demo plays. */
const shownMs = (controller: object): number => Math.round((controller as { poseMs: number }).poseMs);

test('the first , or . of a playing demo goes one frame from the picture, at every speed', async () => {
  for (const speed of [1, 4]) for (const direction of [-1, 1] as const) {
    const { env, time, answer, at, run, now } = await setup();
    at(20_000);
    time.setSpeed(speed);
    env.controller.resume();
    run(1500);
    const shown = shownMs(env.controller);
    assert.ok(shown < now(), 'the picture is behind');
    time.step(direction);
    answer();
    assert.equal(now(), shown + direction * 33, `${speed}x ${direction}`);
    assert.equal(env.state.phase, 'paused');
  }
});

test('Space pauses the slow replay, and , . step inside it', async () => {
  const { env, time, answer, at, run, now } = await setup();
  at(20_000);
  env.controller.resume();
  time.replaySlowly();
  answer();
  run(4000);
  time.togglePlay();
  time.step(1);
  answer();
  assert.equal(now(), 16_033);
  time.step(-1);
  answer();
  assert.equal(now(), 16_000);
  assert.equal(time.slowReplay, true);
  // A step never goes beyond the end of it.
  time.togglePlay();
  while (now() < 19_950) run(100);
  assert.equal(env.state.speed, 0.25);
  const shown = shownMs(env.controller);
  time.step(1);
  answer();
  assert.equal(now(), shown + 33);
  assert.equal(env.state.phase, 'paused');
  while (now() < 20_000) { time.step(1); answer(); }
  assert.equal(now(), 20_000);
  assert.equal(time.slowReplay, false);
  assert.equal(env.state.speed, 1);
  assert.equal(env.state.phase, 'paused', 'who steps wants to stand still');
});

test('up, the speed button, and every jump end the slow replay, and the old speed is back at once', async () => {
  const { env, time, said, answer, at } = await setup();
  time.setSpeed(2);
  const ends: Record<string, () => void> = {
    up: () => time.faster(),
    button: () => time.endSlowReplay(),
    arrow: () => time.skip(5000),
    timeline: () => env.controller.seek(30_000),
    home: () => time.toStart(),
  };
  for (const [name, end] of Object.entries(ends)) {
    at(20_000);
    time.replaySlowly();
    answer();
    end();
    assert.equal(env.state.speed, 2, name);
    assert.equal(time.slowReplay, false, name);
    assert.equal(env.view.slowReplay, false, name);
    answer();
  }
  assert.ok(said.includes('Speed 2x'));
});

test('another speed from the menu or down stays, and the slow replay is over', async () => {
  const { env, time, answer, at, run, now } = await setup();
  at(20_000);
  env.controller.resume();
  time.replaySlowly();
  answer();
  time.slower();
  assert.equal(env.state.speed, 0.1);
  assert.equal(time.slowReplay, false);
  time.replaySlowly();
  answer();
  time.setSpeed(4);
  assert.equal(env.state.speed, 4);
  assert.equal(time.slowReplay, false);
  run(5000);
  assert.equal(now(), 30_000, 'it plays on beyond the moment of the press');
  assert.equal(env.state.speed, 4);
});
