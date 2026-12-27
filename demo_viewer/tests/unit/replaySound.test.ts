import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { ReplaySound } from '../../src/audio/replaySound.ts';
import type { PrefabSounds, SoundWorld } from '../../src/audio/types.ts';
import type { AdvanceDelta, EffectEvent, EntityState, SignalEvent, Snapshot, Vec3 } from '../../src/replay/types.ts';

const NOTHING: PrefabSounds = { definitions: {}, players: [], switches: [], steps: null, fields: {}, effects: {}, engines: [], actions: {}, door: {}, materials: [], silencer: false, brake: false };
const LIMITS = { unlimited: true, total: 100, near: 100, range: 10, fadeOut: 0.05, gap: 0 };
const sound = (name: string): PrefabSounds['definitions'][string] => ({
  name, clips: [[name, 1]], far: [], sources: [{ min: 1, max: 100, volume: 1, rolloff: null, blend: null, spread: null }, null], class: null, loop: false,
  randomStart: false, volume: 1, volumeVariation: 0, pitch: 1, pitchVariation: 0, voices: LIMITS,
}) as unknown as PrefabSounds['definitions'][string];
const PREFABS: Record<string, PrefabSounds> = {
  boom: { ...NOTHING, definitions: { boom: sound('boom') }, players: [{ definition: 'boom', offset: [0, 0, 0], active: true, immediate: true, delay: [0, 0] }] },
  '#7': {
    ...NOTHING, definitions: { open: sound('open'), close: sound('close') }, fields: { reloadSounds: ['open', 'close'] },
    actions: { reload: { duration: 2, moments: [{ time: 0.5, name: 'ThirdPersonReloadSound', number: 0 }, { time: 2.5, name: 'ThirdPersonReloadSound', number: 1 }] } },
  },
};

/** An audio context whose clock the test moves, and that writes down what starts. */
class Context {
  currentTime = 100;
  state = 'suspended';
  sampleRate = 48000;
  destination = {};
  readonly started: { at: number; offset: number; stops: number | null }[] = [];
  constructor() {
    return new Proxy(this, { get: (own, key) => key in own ? own[key as keyof Context] : () => own.node() });
  }
  private node(): unknown {
    const param = (): unknown => ({ value: 0, setTargetAtTime: () => {}, setValueAtTime: () => {}, cancelScheduledValues: () => {} });
    const { started } = this;
    let entry: (typeof started)[number] | null = null;
    const known: Record<string, unknown> = {
      connect: (to: unknown) => to, disconnect: () => {}, getFloatTimeDomainData: () => {},
      start: (at = 0, offset = 0) => { if (known.buffer) started.push(entry = { at, offset, stops: null }); },
      stop: (at = 0) => { if (entry) entry.stops = at; },
    };
    return new Proxy(known, { get: (own, key: string) => own[key] ??= param(), set: (own, key: string, value) => { own[key] = value; return true; } });
  }
  resume(): Promise<void> { this.state = 'running'; return Promise.resolve(); }
  suspend(): Promise<void> { this.state = 'suspended'; return Promise.resolve(); }
  close(): Promise<void> { return Promise.resolve(); }
  decodeAudioData(): Promise<unknown> { return Promise.resolve({ duration: 4, length: 4000, sampleRate: 1000, numberOfChannels: 1, getChannelData: () => new Float32Array(4000).fill(0.5) }); }
}

const settle = async (): Promise<void> => { for (let i = 0; i < 3; i++) await new Promise(done => { setTimeout(done, 4); }); };
const usual = globalThis.fetch;
beforeEach(() => {
  globalThis.fetch = ((url: string) => {
    const name = decodeURIComponent(url).replace('/local/sound/', '');
    if (name === 'mixer') return Promise.resolve(Response.json({ groups: [], underwater: null }));
    if (name.startsWith('prefabs/')) return Promise.resolve(Response.json(Object.fromEntries(name.slice(8).split('|').map(prefab => [prefab, PREFABS[prefab] ?? null]))));
    return Promise.resolve(name.startsWith('clip/') ? new Response(new Uint8Array(4)) : new Response(null, { status: 404 }));
  }) as typeof fetch;
});
afterEach(() => { globalThis.fetch = usual; });

const SETTINGS = { sound: true, volume: 100, gameVolume: 100, voiceVolume: 100, ambientVolume: 60 };
const boom = (tMs: number, seq: number): EffectEvent => ({ tMs, seq, prefabId: 1, prefab: 'boom', type: 0, position: [0, 0, 5], normal: null, scale: null, number: null, entity: null, local: null, bone: null, source: null, sourceSteamId: null });
const player: EntityState = { entity: '5:0', components: { network: { prefabId: 2, group: 0 }, player: { steamId: null, name: null }, heldItem: { itemUid: '77' } } };
const gun: EntityState = { entity: '6:0', components: { network: { prefabId: 7, group: 0 }, heldEntity: { itemUid: '77' } } };

async function stage(): Promise<{ sounds: ReplaySound; context: Context; seek: (tMs: number, more?: Partial<Snapshot>) => Promise<void>; go: (tMs: number, more?: Partial<AdvanceDelta>) => void; play: (toMs: number, speed?: number) => void }> {
  const rows = new Map([[player.entity, player], [gun.entity, gun]]), context = new Context();
  const world = {
    view: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], eyesOf: null, players: [], row: (key: string) => rows.get(key), rows: () => [...rows.values()],
    place: (): Vec3 => [0, 0, 3], heading: () => 0, prefabName: () => null, groundAt: () => 0, landmarks: [], landmark: () => [],
  } as unknown as SoundWorld;
  const sounds = new ReplaySound(world, () => context as unknown as AudioContext);
  let nowMs = 0;
  sounds.open('demo');
  await settle();
  const go = (tMs: number, more: Partial<AdvanceDelta> = {}): void => {
    sounds.applyDelta({ tMs, afterSeq: 0, changed: [], removed: [], chat: [], endpoints: [], activity: [], effects: [], signals: [], ...more } as unknown as AdvanceDelta);
  };
  const play = (toMs: number, speed = 1): void => {
    for (; nowMs < toMs; nowMs += 10 * speed) {
      go(nowMs + 10 * speed);
      sounds.frame(nowMs, true, speed);
      context.currentTime += 0.01;
    }
  };
  const seek = async (tMs: number, more: Partial<Snapshot> = {}): Promise<void> => {
    nowMs = tMs;
    sounds.setSnapshot({ tMs, afterSeq: 0, entities: [...rows.values()], chat: [], endpoints: [], activity: [], effects: [], signals: [], ...more } as unknown as Snapshot);
    sounds.frame(tMs, false, 1);
    await settle();
  };
  await seek(10_000, { effects: [boom(1000, 1)] });
  play(10_200);
  return { sounds, context, seek, go, play };
}

const near = (value: number, wanted: number): void => { assert.ok(Math.abs(value - wanted) < 0.002, `${value} is not ${wanted}`); };

test('a shot is planned when the state brings it, and not after the picture is drawn', async () => {
  const { context, go, play, sounds } = await stage();
  go(10_260, { effects: [boom(10_240, 2)] });
  assert.equal(context.started.length, 1);
  // The clock of the replay was at 10190 ms one picture ago.
  near(context.started[0].at - context.currentTime, 0.04);
  play(10_400);
  assert.equal(context.started.length, 1);
  sounds.dispose();
});

test('what happens while the sound is off is not heard later, and nothing from before goes on', async () => {
  const { sounds, context, go, play } = await stage();
  go(10_210, { effects: [boom(10_205, 2)] });
  sounds.configure({ ...SETTINGS, sound: false });
  assert.notEqual(context.started[0].stops, null);
  go(10_300, { effects: [boom(10_290, 3)] });
  await new Promise(done => { setTimeout(done, 90); });
  assert.equal(context.state, 'suspended');
  sounds.configure(SETTINGS);
  play(10_600);
  assert.equal(context.started.length, 1);
  go(10_610, { effects: [boom(10_605, 4)] });
  assert.equal(context.started.length, 2);
  sounds.dispose();
});

test('a replay that is too fast ends all sounds, and they start anew when it is slower', async () => {
  const { sounds, context, go, play } = await stage();
  go(10_210, { effects: [boom(10_205, 2)] });
  play(12_000, 10);
  assert.notEqual(context.started[0].stops, null);
  go(12_010, { effects: [boom(12_005, 3)] });
  play(12_100, 10);
  play(12_300);
  assert.equal(context.started.length, 1);
  go(12_310, { effects: [boom(12_308, 4)] });
  assert.equal(context.started.length, 2);
  sounds.dispose();
});

test('after a seek, an explosion plays its rest, and a reload goes on', async () => {
  const { sounds, context, seek, play } = await stage();
  const reload: SignalEvent = { kind: 'signal.event', tMs: 19_000, seq: 8, entity: '6:0', signal: 3, text: null, player: '5:0' };
  await seek(20_000, { effects: [boom(10_000, 5), boom(19_000, 6)], signals: [reload] });
  const from = context.currentTime;
  play(22_000);
  const [rest, open, close, ...more] = context.started;
  assert.equal(more.length, 0);
  near(rest.offset, 1);
  near(open.offset, 0.5);
  near(close.at - from, 1.5);
  assert.equal(close.offset, 0);
  sounds.dispose();
});
