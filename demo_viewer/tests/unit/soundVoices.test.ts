import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Mixer } from '../../src/audio/mixer.ts';
import type { SoundFiles } from '../../src/audio/soundFiles.ts';
import type { SoundDefinition } from '../../src/audio/types.ts';
import { VoicePool, chooseRange, dopplerPitch, pickClip, type PlayOptions } from '../../src/audio/voicePool.ts';
import { courseOf, measure, restOf } from '../../src/audio/envelope.ts';
import { crc32, firstAt, opusSeconds, parseVoicePacket, parseVoiceReply } from '../../src/audio/voicePackets.ts';

class Param {
  value = 0;
  readonly targets: number[] = [];
  setTargetAtTime(value: number): void { this.targets.push(value); this.value = value; }
  setValueAtTime(value: number): void { this.targets.push(value); this.value = value; }
}

class Node {
  gain = new Param();
  pan = new Param();
  playbackRate = new Param();
  loop = false;
  channelCount = 2;
  channelCountMode = 'max';
  buffer: unknown = null;
  starts: number[][] = [];
  stops: number[] = [];
  onended: (() => void) | null = null;
  connected = true;
  connect<T>(node: T): T { return node; }
  disconnect(): void { this.connected = false; }
  start(...at: number[]): void { this.starts.push(at); }
  stop(at: number): void { this.stops.push(at); }
}

function setup(weights: Record<string, number> = {}, buffer: unknown = { duration: 2 }, blocked = () => false): { pool: VoicePool; sources: Node[]; gains: Node[]; pans: Node[]; context: { currentTime: number; state: string } } {
  const sources: Node[] = [], gains: Node[] = [], pans: Node[] = [];
  const make = (list: Node[]) => (): Node => { const node = new Node(); list.push(node); return node; };
  const context = { currentTime: 10, state: 'running', createBufferSource: make(sources), createGain: make(gains), createStereoPanner: make(pans) };
  const mixer = { input: () => new Node(), levelOf: (id: string | null) => weights[id ?? ''] ?? 1 } as unknown as Mixer;
  const files = { clip: () => buffer } as unknown as SoundFiles;
  return { pool: new VoicePool(context as unknown as BaseAudioContext, mixer, files, blocked), sources, gains, pans, context };
}

const shape = (max: number) => ({ min: 1, max, volume: 1, rolloff: [[0, 1, -1, -1], [1, 0, -1, -1]] as const, blend: null, spread: null });

function definition(changes: Partial<SoundDefinition> = {}): SoundDefinition {
  return {
    name: 'test', clips: [['near', 1]], far: [], sources: [shape(100), null], class: null, loop: false, randomStart: false,
    volume: 1, volumeVariation: 0, pitch: 1, pitchVariation: 0, voices: { unlimited: false, total: 100, near: 100, range: 10, fadeOut: 0.05, gap: 0.1 }, ...changes,
  };
}

const at = (x: number, changes: Partial<PlayOptions> = {}): PlayOptions => ({ at: 10.5, place: [x, 0, 0], seed: 1, ...changes });

test('far listeners get the far recordings and the second source', () => {
  const sound = definition({ far: [{ distance: 150, clips: [['far', 1]] }], sources: [shape(1000), shape(750)] });
  assert.equal(chooseRange(sound, 149).clips[0][0], 'near');
  assert.equal(chooseRange(sound, 150).clips[0][0], 'far');
  assert.equal(chooseRange(sound, 150).shape?.max, 750);
  assert.equal(pickClip([['a', 1], ['b', 3]], 0.2), 'a');
  assert.equal(pickClip([['a', 1], ['b', 3]], 0.3), 'b');
});

test('level and side follow the listener', () => {
  const { pool, gains, pans, sources } = setup();
  assert.ok(pool.play(definition(), at(25)));
  assert.equal(gains[0].gain.value, 0.75);
  assert.equal(pans[0].pan.value, 1);
  assert.deepEqual(sources[0].starts, [[10.5, 0]]);
  pool.listener.place[0] = 50;
  pool.update();
  assert.equal(pans[0].pan.value, -1);
  assert.equal(pool.play(definition(), at(200, { seed: 2 })), null, 'too far away');
});

test('two sounds of one definition need their gap, but not those of one event', () => {
  const { pool } = setup();
  assert.ok(pool.play(definition(), at(1)));
  const sound = definition();
  assert.ok(pool.play(sound, at(1, { seed: 1 })));
  assert.equal(pool.play(sound, at(1, { seed: 2, at: 10.55 })), null);
  assert.ok(pool.play(sound, at(1, { seed: 3, event: 1, at: 10.55 })));
  assert.ok(pool.play(sound, at(40, { seed: 4, at: 10.55 })), 'farther than the range');
});

test('a voice beyond the limit ends the oldest one near it', () => {
  const { pool, sources } = setup();
  const sound = definition({ voices: { unlimited: false, total: 6, near: 2, range: 1, fadeOut: 0.1, gap: 0 } });
  for (let i = 0; i < 3; i++) assert.ok(pool.play(sound, at(1, { seed: i, at: 10 + i })));
  assert.deepEqual(sources.map(source => source.stops.length), [1, 0, 0]);
});

test('a full pool drops the quietest voice, after the level of its group', () => {
  const { pool } = setup({ quiet: 0.1 });
  pool.limit = 2;
  const kind = { name: 'k', output: 'quiet', firstPerson: null, occluded: null, canOcclude: false, playsOccluded: true, occlusionGain: 1 };
  const quiet = pool.play(definition({ class: kind }), at(1)), loud = pool.play(definition(), at(50));
  assert.ok(pool.play(definition(), at(40)));
  assert.ok(quiet?.ended && !loud?.ended);
  assert.equal(pool.play(definition(), at(90)), null);
  assert.equal(pool.count, 2);
});

test('a thing that comes nearer sounds higher, and one that stays does not', () => {
  assert.equal(dopplerPitch(0, 1), 1);
  assert.ok(Math.abs(dopplerPitch(-34.3, 1) - 1 / 0.9) < 1e-9);
  assert.equal(dopplerPitch(-1000, 1), 2);
  assert.equal(dopplerPitch(5000, 1), 0.5);
  const { pool, sources, context } = setup();
  const loop = definition({ loop: true, doppler: [1, 100] });
  let x = 60;
  const voice = pool.play(loop, at(60, { at: 10, follow: out => { out[0] = x; return true; } }));
  assert.ok(voice);
  for (let k = 0; k < 10; k++) { context.currentTime += 0.05; x -= 1.715; pool.update(); }
  assert.ok(Math.abs(sources[0].playbackRate.value - 1 / 0.9) < 0.01, String(sources[0].playbackRate.value));
  for (let k = 0; k < 10; k++) { context.currentTime += 0.05; pool.update(); }
  assert.ok(Math.abs(sources[0].playbackRate.value - 1) < 0.01);
  // A camera that jumps is not a fast thing.
  context.currentTime += 0.05; x += 40; pool.update();
  assert.ok(Math.abs(sources[0].playbackRate.value - 1) < 0.01);
});

test('a sound without a time, while the replay stands, takes no voice', () => {
  const { pool } = setup();
  assert.equal(pool.play(definition(), at(5, { at: NaN })), null);
  assert.equal(pool.count, 0);
});

test('a shot gets wider while it plays, and the width of its source does not count', () => {
  const { pool, pans, context } = setup();
  const near = { ...shape(100), spread: [[0, 1, 0, 0]] as const, widen: [[0, 0, 0, 0], [1, 0.5, 0, 0]] as const };
  pool.play(definition({ sources: [near, null] }), at(50, { at: 10 }));
  assert.equal(pans[0].pan.value, 1);
  context.currentTime = 11.9;
  pool.update();
  assert.ok(pans[0].pan.value < 0.1, String(pans[0].pan.value));
});

test('a wall covers a sound when it comes between, and lets it go again', () => {
  let wall = false;
  const { pool, gains, context } = setup({}, { duration: 9 }, () => wall);
  const kind = { name: 'k', output: 'out', firstPerson: null, occluded: 'behind', canOcclude: true, playsOccluded: true, occlusionGain: 0.25 };
  assert.ok(pool.play(definition({ class: kind }), at(0, { at: 10 })));
  const [volume, open, covered] = gains;
  assert.deepEqual([volume, open, covered].map(node => node.gain.value), [1, 1, 0]);
  wall = true;
  context.currentTime += 0.05;
  pool.update();
  assert.deepEqual([volume, open, covered].map(node => node.gain.value), [0.25, 0, 1]);
  wall = false;
  pool.update();
  assert.deepEqual([volume, open, covered].map(node => node.gain.value), [1, 1, 0]);
});

test('a wall ends or covers only the classes that it covers', () => {
  const { pool, gains } = setup({}, { duration: 9 }, () => true);
  const kind = { name: 'k', output: 'out', firstPerson: null, occluded: null, canOcclude: false, playsOccluded: false, occlusionGain: 0.25 };
  assert.ok(pool.play(definition({ class: kind }), at(0)));
  assert.equal(gains[0].gain.value, 1);
  assert.equal(pool.play(definition({ class: { ...kind, canOcclude: true } }), at(0)), null);
});

/** A recording of two seconds that is silent after the first one. */
function recording(): AudioBuffer {
  const samples = Float32Array.from({ length: 2000 }, (_, i) => i < 100 ? 0.8 : i < 1000 ? 0.08 : 0);
  const buffer = { duration: 2, length: 2000, sampleRate: 1000, numberOfChannels: 1, getChannelData: () => samples } as unknown as AudioBuffer;
  measure(buffer);
  return buffer;
}

test('the rest of a recording gets quieter, down to nothing at its end', () => {
  const buffer = recording();
  assert.deepEqual([0, 0.05, 0.5, 1.5, 9].map(at => Math.round(restOf(buffer, at) * 100)), [100, 100, 10, 0, 0]);
  assert.equal(restOf({}, 5), 1);
  assert.deepEqual([...courseOf([new Float32Array(40)], 1000)], [0, 0]);
});

test('a full pool takes the voice of a sound that is nearly over, and a silent end needs none', () => {
  const { pool, context } = setup({}, recording());
  pool.limit = 4;
  const old = pool.play(definition(), at(1, { at: 10 }));
  context.currentTime = 10.5;
  const news = [60, 60, 50].map(x => pool.play(definition(), at(x)));
  assert.ok(old?.ended && news.every(voice => voice && !voice.ended));
  context.currentTime = 11.6;
  pool.update();
  assert.equal(pool.playing.filter(voice => 'stopping' in voice && voice.stopping).length, 3);
});

test('a sound that played slowly goes on when the replay is faster again', () => {
  const { pool, sources, context } = setup({}, recording());
  pool.speed = 0.25;
  assert.ok(pool.play(definition(), at(1, { at: 10 })));
  // Two seconds at a quarter of the speed are half a second of the recording.
  context.currentTime = 12;
  pool.update();
  pool.speed = 1;
  pool.update();
  context.currentTime = 12.3;
  pool.update();
  assert.deepEqual(sources[0].stops, []);
  assert.equal(sources[0].playbackRate.value, 1);
});

test('shots do not break off a loop, and loops only take places of quieter loops', () => {
  const { pool } = setup();
  pool.limit = 3;
  const loop = definition({ loop: true }), quiet = pool.play(loop, at(80));
  for (let i = 0; i < 9; i++) pool.play(definition(), at(1, { seed: i }));
  assert.ok(quiet && !quiet.ended);
  assert.equal(pool.count, 3);
  assert.equal(pool.play(loop, at(78, { seed: 20 })), null);
  assert.ok(pool.play(loop, at(10, { seed: 21 })));
  assert.ok(quiet.ended);
  assert.equal(pool.count, 3);
});

test('a sound that is over already takes the place of no other', () => {
  const { pool, context } = setup();
  pool.limit = 1;
  const quiet = pool.play(definition(), at(90, { at: 12 }));
  context.currentTime = 13;
  assert.equal(pool.play(definition(), at(1, { at: 5 })), null);
  assert.ok(!quiet?.ended);
});

test('sounds end without a step, and one that begins in its middle has none either', () => {
  const { pool, sources, gains, context } = setup();
  const voice = pool.play(definition(), at(1, { at: 10 }));
  assert.deepEqual(gains[0].gain.targets, [], 'the start of a recording is not changed');
  assert.ok(voice);
  pool.stop(voice, 0.1);
  // The level falls with a quarter of the time, so less than a five hundredth is left.
  assert.ok(Math.exp(-(sources[0].stops[0] - 10) / (0.1 / 4)) < 1 / 500);
  context.currentTime = 11;
  pool.play(definition(), at(1, { at: 10, seed: 2 }));
  assert.equal(gains[1].gain.targets[0], 0);
  assert.ok(gains[1].gain.targets[1] > 0);
});

test('nothing starts while the pool is closed, and a seek in a pause leaves nothing to hear', () => {
  const { pool, gains, context } = setup();
  pool.open = false;
  assert.equal(pool.play(definition(), at(1)), null);
  pool.open = true;
  pool.play(definition(), at(1));
  context.state = 'suspended';
  pool.stopAll();
  assert.equal(pool.count, 0);
  assert.ok(!gains[0].connected);
});

test('a late sound starts inside of its recording, or not at all', () => {
  const { pool, sources, context } = setup();
  context.currentTime = 11.5;
  pool.play(definition(), at(1));
  assert.deepEqual(sources[0].starts, [[11.5, 1]]);
  context.currentTime = 12.4;
  pool.play(definition(), at(1));
  assert.equal(sources.length, 1);
  assert.equal(pool.count, 1);
});

/** A packet that holds no recording of anybody: the frames are counted bytes. */
function packet(): Uint8Array {
  const frames = [3, 0, 7, 0, 0x48, 1, 2, 2, 0, 8, 0, 0x48, 9, 0xff, 0xff];
  const body = [1, 2, 3, 4, 5, 6, 7, 8, 11, 0xc0, 0x5d, 6, frames.length, 0, ...frames, 0, 0xe0, 1];
  const bytes = new Uint8Array(body.length + 4);
  bytes.set(body);
  new DataView(bytes.buffer).setUint32(body.length, crc32(bytes.subarray(0, body.length)), true);
  return bytes;
}

test('a voice packet is read, and a damaged one is not', () => {
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
  const bytes = packet(), read = parseVoicePacket(bytes);
  assert.equal(read?.rate, 24000);
  assert.deepEqual(read?.parts.map(part => part.kind === 'frame' ? [part.number, part.data.length] : part.kind === 'silence' ? part.samples : 'end'), [[7, 3], [8, 2], 'end', 480]);
  bytes[20] ^= 1;
  assert.equal(parseVoicePacket(bytes), null);
  assert.equal(parseVoicePacket(new Uint8Array(3)), null);
});

test('a reply of voice records is split, and a cut one is refused', () => {
  const bytes = new Uint8Array(8 + 2 * 12 + 3), view = new DataView(bytes.buffer);
  [2, 1, 100, 55, 1].forEach((value, i) => view.setUint32(i * 4, value, true));
  [200, 56, 2].forEach((value, i) => view.setUint32(21 + i * 4, value, true));
  const { next, last, records } = parseVoiceReply(bytes);
  assert.deepEqual([next, last, records.map(({ tMs, speaker, payload }) => [tMs, speaker, payload.length])], [2, true, [[100, 55, 1], [200, 56, 2]]]);
  assert.equal(firstAt(records, 150), 1);
  assert.equal(firstAt(records, 201), 2);
  assert.throws(() => parseVoiceReply(bytes.subarray(0, 30)));
});

test('the length of an Opus packet comes from its first byte', () => {
  assert.equal(opusSeconds(new Uint8Array([0x48])), 0.02);
  assert.equal(opusSeconds(new Uint8Array([0x49])), 0.04);
  assert.equal(opusSeconds(new Uint8Array([0x4b, 3])), 0.06);
  assert.equal(opusSeconds(new Uint8Array([31 << 3])), 0.02);
  assert.equal(opusSeconds(new Uint8Array()), 0);
});
