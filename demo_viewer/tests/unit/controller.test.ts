import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PlaybackState } from '../../src/state/playback.ts';
import { timeLabel } from '../../src/utils.ts';
import type { SoundSurface } from '../../src/audio/replaySound.ts';
import type { Manifest } from '../../src/replay/types.ts';
import { delta, makeEnv, manifest, openAndReady, row, snapshot, tick } from './controllerEnv.ts';

test('playback state: transition collapsing and rate-scaled clock math', () => {
  const time = { now: 0 };
  const state = new PlaybackState(() => time.now);
  assert.equal(state.phase, 'open');
  assert.equal(state.transition('playing'), true);
  assert.equal(state.phase, 'playing');
  // Re-entering 'playing' while already playing is collapsed unless a reason is given.
  assert.equal(state.transition('playing'), false);
  assert.equal(state.phase, 'playing');
  // A reason re-emits the transition even when already playing.
  assert.equal(state.transition('playing', 'reason'), true);
  assert.equal(state.phase, 'playing');
  state.pauseReason = 'paused because';
  assert.equal(state.displayReason('paused', ''), 'paused because');
  assert.equal(state.displayReason('ready', ''), '');

  state.duration = 1000;
  state.speed = 2;
  state.anchorReplay = 0;
  state.anchorReal = 10;
  time.now = 110;
  assert.equal(state.clockPosition(110), 200);
  assert.equal(state.clockTarget(110), 200);
  assert.equal(state.clockTarget(2000), 1000); // clamped to duration
  time.now = 200;
  state.anchorClock(500);
  assert.equal(state.anchorReplay, 500);
  assert.equal(state.anchorReal, 200);
  assert.equal(state.clampTarget(1500), 1000);
  assert.equal(state.clampTarget(-5), 0);
  assert.equal(state.clampTarget(505.6), 506);
  assert.equal(timeLabel(501_000), '8:21');
});

test('openFile drives loading → ready and applies the frozen snapshot', async () => {
  const env = makeEnv();
  const client = await openAndReady(env, 'match.rustreplay');

  assert.equal(client.timings[0], false); // timing posted disabled on open
  assert.equal(env.state.phase, 'ready');
  assert.equal(env.view.phases.some(p => p.phase === 'loading'), true);
  assert.equal(env.view.shows.length, 1);
  assert.equal(env.view.shows[0].entities.length, 1);
  assert.equal(env.view.shows[0].tMs, 0);
  assert.equal(env.scene.setSnapshots.length, 1);
  assert.equal(env.scene.terrainCalls, 1);
  assert.equal(env.view.manifests.length, 1);
  assert.equal(env.view.players.length, 1);
});

test('a demo that the launcher opens at a raid never shows 0:00', async () => {
  const env = makeEnv({ autoplay: true });
  env.controller.openFile(new File(['x'], 'demo.dem'), 700_000);
  const client = env.clientFactory.clients[0];
  assert.equal(env.view.phases.at(-1)!.reason, 'Reading the demo up to 11:40');
  client.emit({ type: 'ready', manifest: { ...manifest, durationMs: 900_000 }, terrain: null, snapshot: snapshot(0, [row('1:0', 1)]), players: { players: [] } });
  await tick();
  assert.deepEqual(client.seeks, [700_000]);
  assert.deepEqual(env.view.targets.slice(0, 1), [700_000], 'the playhead stands there at once');
  assert.equal(env.state.playing, true);
  env.controller.frame(1);
  assert.equal(env.state.phase, 'loading', 'the card stays');
  assert.equal(env.view.shows.length, 0);
  assert.equal(env.scene.setSnapshots.length, 0);

  client.emit({ type: 'snapshot', snapshot: snapshot(700_000) });
  env.controller.frame(2);
  assert.equal(env.state.phase, 'playing');
  assert.deepEqual(env.view.shows.map(shown => shown.tMs), [700_000]);
});

test('a live demo that is still loading its map tells the scene', async () => {
  for (const [terrain, session, expected] of [[{}, 'a', 1], [null, 'a', 0], [{}, undefined, 0]] as const) {
    const env = makeEnv();
    env.controller.openFile(new File(['x'], 'demo.dem'));
    env.clientFactory.clients[0].emit({
      type: 'ready', manifest: { ...manifest, terrain } as Manifest, terrain: null, snapshot: snapshot(0, [row('1:0', 1)]),
      players: { players: [] }, ...(session === undefined ? {} : { session }),
    });
    await tick();
    assert.equal(env.scene.terrainExpected, expected);
  }
});

test('an in-flight advance completes after pause and lands both cursors', async () => {
  const env = makeEnv();
  const client = await openAndReady(env);

  env.time = 1000;
  env.controller.resume();
  assert.equal(env.state.playing, true);

  env.controller.frame(1010); // clock reads 10 > 0 → advance requested
  assert.equal(env.state.pending, true);
  assert.equal(env.state.pendingKind, 'advance');
  assert.equal(client.advances.length, 1);
  assert.deepEqual(client.advances[0], { tMs: 10, afterSeq: 0, speed: 1 });

  // Pause while the advance is in flight: the request is deliberately NOT canceled.
  env.controller.pause('pausing');
  assert.equal(env.state.playing, false);
  assert.equal(env.state.pending, true);
  assert.equal(env.state.phase, 'paused');

  // The pre-pause advance reply lands and is applied as the final cursor.
  const moved = row('1:0', 1, { transform: { position: [9, 2, 3], rotation: [0, 0, 0], space: 'world', positionSource: 'base-entity', rotationSource: 'base-entity', segment: 0, discontinuity: false } });
  client.emit({ type: 'advance', delta: delta(10, [moved]) });
  await tick();
  assert.equal(env.state.pending, false);
  assert.equal(env.state.pendingKind, null);
  assert.equal(env.state.phase, 'paused');

  // The completed-while-paused advance forces a present past the 250 ms throttle.
  env.controller.frame(1011);
  assert.equal(env.scene.deltas.length, 1);
  assert.deepEqual(env.scene.deltas[0].changed[0].components.transform!.position, [9, 2, 3]);
  assert.equal(env.scene.deltas[0].tMs, 10);
  assert.equal(env.view.shows.length, 2);
  assert.equal(env.view.shows[1].tMs, 10);
});

test('a late state holds the picture once, and nothing jumps after it', async () => {
  const env = makeEnv();
  const client = await openAndReady(env);
  env.time = 1000;
  env.controller.resume();
  const steps: number[] = [];
  let due = 0, last = 0;
  for (let i = 1; i <= 100; i++) {
    const now = env.time = 1000 + i * 8;
    if (env.state.pending && now >= due) { client.emit({ type: 'advance', delta: delta(client.advances.at(-1)!.tMs) }); await tick(); }
    const asked = client.advances.length;
    env.controller.frame(now);
    // One reply takes 60 ms, all others less than a frame.
    if (client.advances.length > asked) due = now + (i === 50 ? 60 : 5);
    const pose = env.scene.poses.at(-1) ?? 0;
    if (i > 10) steps.push(pose - last);
    last = pose;
  }
  assert.ok(steps.some(step => step < 1), 'the late state holds the picture');
  assert.ok(Math.max(...steps) < 8.1, `the longest step is ${Math.max(...steps)}`);
});

test('play and pause during a jump only choose what happens at its target', async () => {
  const env = makeEnv();
  const client = await openAndReady(env);
  env.controller.resume();
  env.controller.seek(500);
  env.controller.pause();
  assert.equal(env.state.pendingKind, 'seek', 'the jump goes on');
  assert.equal(env.state.phase, 'seeking');
  assert.equal(env.view.playIcons.at(-1), false);
  client.emit({ type: 'snapshot', snapshot: snapshot(500) });
  assert.equal(env.state.phase, 'paused');

  env.controller.seek(700);
  env.controller.resume();
  assert.deepEqual(client.seeks, [500, 700], 'no second jump');
  client.emit({ type: 'snapshot', snapshot: snapshot(700) });
  assert.equal(env.state.phase, 'playing');
});

test('replies from a superseded file are dropped', async () => {
  const env = makeEnv();
  const clientA = await openAndReady(env);

  env.controller.openFile(new File(['x'], 'b.rustreplay'));
  const clientB = env.clientFactory.clients[1];
  assert.ok(clientB);
  assert.equal(env.state.phase, 'loading');
  assert.equal(env.state.pending, true); // the fresh 'open' request is in flight
  assert.equal(clientA.closes, 1); // the old client was closed at the new file

  // A late reply from the old file's client must not leak into the new session.
  const shows = env.view.shows.length, snapshotApplies = env.scene.setSnapshots.length;
  clientA.emit({ type: 'snapshot', snapshot: snapshot(0, [row('9:0', 9)]) });
  await tick();
  assert.equal(env.scene.setSnapshots.length, snapshotApplies);
  assert.equal(env.view.shows.length, shows);
  assert.equal(env.state.phase, 'loading');

  // The fresh client still works.
  clientB.emit({
    type: 'ready', manifest, terrain: null, snapshot: snapshot(0, [row('2:0', 2)]),
    players: { players: [] },
  });
  await tick();
  env.controller.frame(2);
  assert.equal(env.state.phase, 'ready');
  assert.ok(env.view.shows.at(-1)!.entities.some(entry => entry.entity === '2:0'));
});

test('deltas merge into one scene apply and the UI refresh is throttled', async () => {
  const env = makeEnv();
  const client = await openAndReady(env); // lastUI = 1 after the ready flush

  env.time = 100;
  env.controller.resume();
  env.controller.frame(200); // advance requested, no presentation staged yet
  assert.equal(client.advances.length, 1);
  const moved = row('1:0', 1, { transform: { position: [4, 2, 3], rotation: [0, 0, 0], space: 'world', positionSource: 'base-entity', rotationSource: 'base-entity', segment: 0, discontinuity: false } });
  client.emit({ type: 'advance', delta: delta(50, [moved, row('2:0', 2)]) });
  await tick();

  // Frame within the 250 ms UI throttle: the delta reaches the scene and the
  // frozen source, but the user-facing refresh is skipped.
  env.controller.frame(210);
  assert.equal(env.scene.deltas.length, 1);
  assert.equal(env.scene.deltas[0].changed.length, 2);
  assert.equal(env.scene.deltas[0].tMs, 50);
  assert.equal(env.view.shows.length, 1); // throttled: no new show inside 250 ms

  // A forced present bypasses the throttle.
  env.controller.onSelect('1:0');
  env.controller.frame(220);
  assert.equal(env.view.shows.length, 2);
});

test('an advance reaching the duration ends playback', async () => {
  const env = makeEnv();
  const client = await openAndReady(env);

  env.time = 100;
  env.controller.resume();
  env.controller.frame(1100); // clock reads 1000 → advance to the end
  assert.equal(client.advances.length, 1);
  client.emit({ type: 'advance', delta: delta(1000, []) });
  await tick();
  assert.equal(env.state.playing, false);
  assert.equal(env.state.phase, 'ended');
});

test('play at the end restarts from the beginning after the seek reply', async () => {
  const env = makeEnv();
  const client = await openAndReady(env);

  env.time = 100;
  env.controller.resume();
  env.controller.frame(1100); // clock reads 1000 → advance to the end
  client.emit({ type: 'advance', delta: delta(1000, []) });
  await tick();
  assert.equal(env.state.phase, 'ended');
  assert.equal(env.state.playing, false);

  // Press play at the end: the seek to the start is posted, but a frame runs
  // before its reply and must not mark playback ended again.
  env.controller.resume();
  assert.equal(env.state.playing, true);
  assert.equal(env.state.phase, 'seeking');
  assert.equal(env.state.pendingKind, 'seek');
  assert.equal(client.seeks.at(-1), 0);
  env.controller.frame(1200);
  assert.equal(env.state.phase, 'seeking', 'the end check must not run while the restart seek is pending');
  assert.equal(env.state.playing, true);

  client.emit({ type: 'snapshot', snapshot: snapshot(0, [row('1:0', 1)]) });
  await tick();
  assert.equal(env.state.phase, 'playing');
  assert.equal(env.state.playing, true);

  const advances = client.advances.length;
  env.time = 1200;
  env.controller.frame(1300);
  assert.equal(client.advances.length, advances + 1, 'playback advances again from the restarted cursor');
});

test('a stalled advance transitions to buffering and heals on reply', async () => {
  const env = makeEnv();
  const client = await openAndReady(env);

  env.time = 100;
  env.controller.resume();
  env.controller.frame(150); // advance requested at 50 ms
  assert.equal(env.state.pending, true);

  for (env.time = 200; env.time <= 1000; env.time += 50) env.controller.frame(env.time); // stall → buffering
  assert.equal(env.state.phase, 'buffering');
  assert.equal(env.state.anchorReplay, 0);

  client.emit({ type: 'advance', delta: delta(50, []) });
  await tick();
  assert.equal(env.state.phase, 'playing');
  assert.equal(env.state.anchorReplay, 50);
});

test('slow pictures and short waits take no time from the playback', async () => {
  const env = makeEnv();
  const client = await openAndReady(env);
  env.time = 0;
  env.controller.resume();
  for (let i = 1; i <= 3; i++) {
    // The page reads the answer only after the next picture has begun.
    env.time = i * 300;
    env.controller.frame(env.time);
    const { tMs } = client.advances.at(-1)!;
    env.controller.frame(env.time + 1);
    assert.equal(env.state.phase, 'playing');
    assert.equal(tMs, i * 300, 'the next state reaches up to the present');
    client.emit({ type: 'advance', delta: delta(tMs, []) });
    await tick();
  }
});

test('speed change preserves the current clock position', async () => {
  const env = makeEnv();
  await openAndReady(env);

  env.time = 100;
  env.controller.resume();
  env.time = 300;
  env.controller.setSpeed(4);
  assert.equal(env.state.speed, 4);
  assert.equal(env.state.anchorReplay, 200); // 0 + (300 − 100) × 1, old rate
  assert.equal(env.state.anchorReal, 300);
  assert.equal(env.state.clockPosition(400), 600); // 200 + (400 − 300) × 4
  // An unknown rate is ignored.
  env.controller.setSpeed(3);
  assert.equal(env.state.speed, 4);
});

test('a hidden tab during loading keeps the loading phase', async () => {
  const env = makeEnv();
  env.controller.openFile(new File(['x'], 'loading.rustreplay'));
  assert.equal(env.state.phase, 'loading');
  assert.equal(env.state.pending, true);
  env.controller.onVisibility(true);
  assert.equal(env.state.phase, 'loading');
  assert.equal(env.state.pending, true);
});

test('the sound hears of a hidden tab at once, because no picture follows', async () => {
  const told: boolean[] = [], ignore = (): void => {};
  const sound: SoundSurface = { open: ignore, setGround: ignore, setSnapshot: ignore, applyDelta: ignore, reset: ignore, dispose: ignore, frame: (_, playing) => { told.push(playing); } };
  const env = makeEnv({ sound });
  await openAndReady(env);
  told.length = 0;
  env.controller.resume();
  env.controller.frame(17);
  env.controller.onVisibility(true);
  assert.deepEqual(told, [true, false]);
});

test('the sound goes on while the picture waits for data', async () => {
  const told: boolean[] = [], ignore = (): void => {};
  const sound: SoundSurface = { open: ignore, setGround: ignore, setSnapshot: ignore, applyDelta: ignore, reset: ignore, dispose: ignore, frame: (_, playing) => { told.push(playing); } };
  const env = makeEnv({ sound });
  await openAndReady(env);
  env.time = 100;
  env.controller.resume();
  env.controller.frame(150);
  for (env.time = 200; env.time <= 1000; env.time += 50) env.controller.frame(env.time);
  told.length = 0;
  env.controller.frame(1010);
  assert.equal(env.state.phase, 'buffering');
  assert.deepEqual(told, [true]);
});

test('a viewer with autoplay plays as soon as the demo is ready', async () => {
  const env = makeEnv({ autoplay: true });
  await openAndReady(env);
  assert.equal(env.state.playing, true);
});

test('visibility hidden pauses an active session', async () => {
  const env = makeEnv();
  await openAndReady(env);
  env.controller.resume();
  env.controller.onVisibility(true);
  assert.equal(env.state.playing, false);
  assert.equal(env.state.phase, 'paused');
  assert.deepEqual(env.view.logged, []);
  // Nobody could read it before.
  env.controller.onVisibility(false);
  assert.deepEqual(env.view.logged, ['Paused while the window was hidden.']);
  env.controller.onVisibility(true);
  env.controller.onVisibility(false);
  assert.equal(env.view.logged.length, 1, 'a demo that was paused before says nothing');
});

test('benchmark autoplay defers a resume once ready', async () => {
  const env = makeEnv({ benchmark: true, benchmarkSpeed: 10, benchmarkAutoplay: true });
  const client = await openAndReady(env);
  assert.equal(client.timings[0], true);
  assert.equal(env.state.speed, 10);
  assert.equal(env.deferred.length, 1);
  env.deferred[0]();
  assert.equal(env.state.playing, true);
  assert.equal(env.state.phase, 'playing');
});

test('dispose closes the client and stops exports', async () => {
  const env = makeEnv();
  const client = await openAndReady(env);
  env.controller.log.exportChat();
  const worker = env.exportWorkers[0];
  env.controller.dispose();
  assert.equal(env.state.disposed, true);
  assert.equal(client.closes, 1);
  assert.equal(worker.terminated, 1);
  assert.equal(env.state.playing, false);
});

test('a demo that still loads can get another start, and wait', async () => {
  const env = makeEnv({ autoplay: true });
  env.controller.openFile(new File(['x'], 'demo.dem'), 700);
  const [client] = env.clientFactory.clients;
  env.controller.setStart({ startMs: 300 });
  env.controller.setStart({ play: false });
  client.emit({ type: 'ready', manifest, terrain: null, snapshot: snapshot(0), players: { players: [] } });
  await tick();
  assert.deepEqual(client.seeks, [300]);
  assert.equal(env.state.playing, false);
  client.emit({ type: 'snapshot', snapshot: snapshot(300) });
  assert.equal(env.state.phase, 'paused');
  assert.equal(env.controller.opened, 1);
  env.controller.setStart({ startMs: 500, play: true });
  assert.deepEqual(client.seeks, [300, 500], 'the file is there already');
  assert.equal(env.state.playing, true);
  env.controller.openFile(new File(['x'], 'demo.dem'));
  env.clientFactory.clients[1].emit({ type: 'ready', manifest, terrain: null, snapshot: snapshot(0), players: { players: [] } });
  await tick();
  assert.equal(env.state.playing, true, 'the next demo plays at once');
});
