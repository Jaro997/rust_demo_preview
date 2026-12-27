import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ReplayArchive } from '../../src/replay/archive.ts';
import { EarlyBaseFinder } from '../../src/replay/earlyBases.ts';
import { ReplayEngine } from '../../src/replay/engine.ts';
import { applyEvent, emptyState } from '../../src/replay/reducer.ts';
import { limitSignals, MAX_SIGNALS, SIGNAL_LOOKBACK_MS } from '../../src/replay/signals.ts';
import { validateEntity, validateEvent } from '../../src/replay/validation.ts';
import { SnapshotStage } from '../../src/state/snapshotStage.ts';
import type { AdvanceDelta, ReplayEvent, SignalEvent, Snapshot } from '../../src/replay/types.ts';
import { archiveBlob, replaceTimeline } from './conformance.ts';

const network = { prefabId: 42, group: 0 };
/** A player that holds a weapon. */
const player: ReplayEvent = { tMs: 0, seq: 0, kind: 'entity.spawn', entity: '1:0', components: { network, player: { steamId: '5', name: 'Bob' } } };
const weapon: ReplayEvent = { tMs: 0, seq: 1, kind: 'entity.spawn', entity: '2:0', components: { network, parent: { networkId: '1', entity: '1:0', bone: null } } };
const signal = (tMs: number, seq: number, number = 0, entity = '2:0'): SignalEvent => ({ tMs, seq, kind: 'signal.event', entity, signal: number, text: null, player: '1:0' });
const seqs = (value: Pick<Snapshot, 'signals'>): number[] => value.signals.map(event => event.seq);

async function withEngine(rows: ReplayEvent[], run: (engine: ReplayEngine, archive: ReplayArchive) => Promise<void>, cap?: number, durationMs?: number): Promise<void> {
  const archive = await ReplayArchive.open(await archiveBlob((entries, manifest) => {
    replaceTimeline(entries, manifest, [player, weapon, ...rows]);
    if (durationMs === undefined) return;
    // Every checkpoint after the first has the same rows.
    manifest.durationMs = durationMs;
    const [first, second] = manifest.checkpoints;
    manifest.checkpoints = Array.from({ length: Math.floor(durationMs / 30_000) + 1 }, (_, id) => {
      if (id === 0) return first;
      const path = `checkpoints/${String(id).padStart(6, '0')}/000000.jsonl`;
      entries.set(path, entries.get(second.entries[0].path)!);
      return { ...second, tMs: id * 30_000, afterSeq: 1 + rows.filter(row => row.tMs <= id * 30_000).length, entries: [{ ...second.entries[0], path }] };
    });
  }));
  try { await run(new ReplayEngine(archive, cap), archive); } finally { await archive.close(); }
}

test('an advance gives the signals after the previous time, in order', async () => {
  const rows = [signal(100, 2), signal(200, 3, 3), signal(200, 4), signal(300, 5), signal(700, 6)];
  await withEngine(rows, async engine => {
    assert.deepEqual(seqs(await engine.seek(0)), []);
    assert.deepEqual(seqs(await engine.advance(99)), []);
    const delta = await engine.advance(200);
    assert.deepEqual(delta.signals, rows.slice(0, 3));
    assert.deepEqual(delta.changed, [], 'a signal changes no entity');
    assert.deepEqual(seqs(await engine.advance(200)), []);
    assert.deepEqual(seqs(await engine.advance(1000)), [5, 6]);
  });
});

test('a seek gives the signals of the last five seconds, also across chunks and a checkpoint', async () => {
  // The chunks of the test archive end after 5 s, and the checkpoint is at 30 s.
  const times = [24_000, 26_000, 26_001, 29_000, 29_990, 30_000, 30_500, 31_000];
  await withEngine(times.map((tMs, at) => signal(tMs, at + 2)), async (engine, archive) => {
    const expected = (target: number): number[] => times.flatMap((tMs, at) => tMs > target - SIGNAL_LOOKBACK_MS && tMs <= target ? [at + 2] : []);
    assert.deepEqual(expected(31_000), [4, 5, 6, 7, 8, 9]);
    for (const target of [31_000, 30_000, 29_999, 0, 24_000, 30_500, 31_000, 25_000]) {
      assert.deepEqual(seqs(await engine.seek(target)), expected(target), `held engine at ${target}`);
      assert.deepEqual(seqs(await new ReplayEngine(archive).seek(target)), expected(target), `new engine at ${target}`);
    }
  });
});

test('a split step delivers every signal once', async () => {
  const rows = Array.from({ length: 10 }, (_, at) => signal(500, at + 2, at));
  await withEngine(rows, async engine => {
    await engine.seek(0);
    const got: number[] = [];
    for (let i = 0; i < 4; i++) got.push(...seqs(await engine.advance(500)));
    assert.deepEqual(got, rows.map(row => row.seq));
  }, 3);
});

test('a jump at high speed gives the latest signals only, and none twice', async () => {
  const rows = [signal(1_000, 2), signal(90_000, 3), signal(96_000, 4), signal(98_000, 5), signal(99_000, 6), signal(99_000, 7), signal(99_000, 8)];
  await withEngine(rows, async engine => {
    await engine.seek(0);
    assert.deepEqual(seqs(await engine.advance(98_500, undefined, 100)), [4, 5]);
    assert.deepEqual(seqs(await engine.advance(100_000, undefined, 100)), [6, 7, 8]);
  }, undefined, 100_000);
  await withEngine(rows, async engine => {
    await engine.seek(0);
    const jump = await engine.advance(100_000, undefined, 100);
    assert.equal(jump.tMs, 99_000, 'the cap ends the step between signals of one time');
    assert.deepEqual([...seqs(jump), ...seqs(await engine.advance(100_000, undefined, 100))], [4, 5, 6, 7, 8]);
  }, 4, 100_000);
});

test('a long list keeps the newest signal of each entity and kind', () => {
  const few = Array.from({ length: MAX_SIGNALS }, (_, seq) => signal(seq, seq));
  assert.equal(limitSignals(few), few);
  const reload = signal(0, 0, 3);
  const burst = [reload, ...Array.from({ length: 1_000 }, (_, at) => signal(at, at + 1))];
  assert.deepEqual(seqs({ signals: limitSignals(burst) }), [0, 1_000]);
  const many = Array.from({ length: 1_000 }, (_, seq) => signal(seq, seq, 0, `${seq}:0`));
  assert.deepEqual(limitSignals(many), many.slice(-MAX_SIGNALS));
});

test('the scene gets the signals of every step since it was drawn', () => {
  const stage = new SnapshotStage(), rest = { chat: [], endpoints: [], activity: [] };
  const step = (...signals: SignalEvent[]): AdvanceDelta => ({ tMs: 0, afterSeq: 0, changed: [], removed: [], ...rest, signals });
  const taken = (): number[] | undefined => {
    const update = stage.takeSceneUpdate();
    return update ? seqs(update.kind === 'full' ? update.snapshot : update.delta) : undefined;
  };
  stage.applyFull({ tMs: 0, afterSeq: 0, entities: [], ...rest, signals: [signal(0, 1)] });
  stage.applyDelta(step(signal(1, 2)));
  assert.deepEqual(taken(), [1, 2]);
  assert.equal(taken(), undefined);
  stage.applyDelta(step(signal(2, 3)));
  stage.applyDelta(step());
  stage.applyDelta(step(signal(3, 4)));
  assert.deepEqual(taken(), [3, 4]);
  stage.applyDelta(step());
  assert.deepEqual(taken(), []);
  stage.applyDelta(step(signal(4, 5)));
  stage.applyFull({ tMs: 0, afterSeq: 0, entities: [], ...rest, signals: [signal(9, 6)] });
  assert.deepEqual(taken(), [6], 'a seek drops the signals before it');
});

test('signals and appearances validate strictly', () => {
  const gesture = { ...signal(1, 1, 9), text: 'wave', player: null };
  validateEvent(gesture, 1_000);
  for (const bad of [{ signal: -1 }, { signal: 0.5 }, { entity: '2' }, { text: 1 }, { player: '1' }, { extra: 1 }]) {
    assert.throws(() => validateEvent({ ...gesture, ...bad }, 1_000), JSON.stringify(bad));
  }
  const { text: _, ...short } = gesture;
  assert.throws(() => validateEvent(short, 1_000));

  const row = (appearance?: unknown): unknown => ({ entity: '1:0', components: { network, player: { steamId: '5', name: 'Bob', ...(appearance !== undefined && { appearance }) } } });
  // Recordings from before the field do not have the key.
  for (const good of [undefined, null, { packed: '18446744073709551615', extra: 4_294_967_295, cosmetics: [1, 2] }]) validateEntity(row(good));
  for (const bad of [{ packed: 1, extra: 0, cosmetics: [] }, { packed: '1', extra: 0 }, { packed: '1', extra: 0, cosmetics: [-1] }]) assert.throws(() => validateEntity(row(bad)));
});

test('an emote is a part of the player that stays until it is cleared', async () => {
  const emote = { id: 478_760_625, startMs: 1_000 };
  const patch = (tMs: number, seq: number, change: Pick<Extract<ReplayEvent, { kind: 'entity.patch' }>, 'set' | 'clear'>): ReplayEvent => ({ tMs, seq, kind: 'entity.patch', entity: '1:0', ...change });
  const rows = [patch(1_000, 2, { set: { emote }, clear: [] }), patch(29_500, 3, { set: {}, clear: ['emote'] })];
  await withEngine(rows, async engine => {
    const at = async (tMs: number): Promise<unknown> => (await engine.seek(tMs)).entities.find(({ entity }) => entity === '1:0')?.components.emote;
    // A loop goes on much longer than signals are looked back for.
    for (const [tMs, expected] of [[29_000, emote], [29_600, undefined], [999, undefined], [1_000, emote]] as const) assert.deepEqual(await at(tMs), expected, String(tMs));
  });
  const row = (value: unknown): unknown => ({ entity: '1:0', components: { network, emote: value } });
  const rps = { tMs: 5, hand: 2, outcome: 0 };
  for (const good of [emote, { id: 4_294_967_295, startMs: 0, rps }]) validateEntity(row(good));
  for (const bad of [null, { id: -1, startMs: 0 }, { id: 1 }, { ...emote, startMs: 0.5 }, { ...emote, rps: null }, { ...emote, rps: { tMs: 5, hand: 2 } }, { ...emote, extra: 1 }]) assert.throws(() => validateEntity(row(bad)), JSON.stringify(bad));
});

test('a signal needs live entities, and it is no sign of an early base', () => {
  const state = emptyState();
  applyEvent(state, player);
  assert.throws(() => applyEvent(state, signal(0, 1)), /Signal requires active lifetimes/);
  applyEvent(state, weapon);
  applyEvent(state, signal(0, 2));
  assert.equal(state.afterSeq, 2);
  assert.equal(state.sampleTimes.get('2:0'), undefined);

  const finder = new EarlyBaseFinder();
  finder.read(signal(0, 0));
  finder.reach(60_000);
  assert.equal(finder.done, false, 'only an entity starts the search');
});
