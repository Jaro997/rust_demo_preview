import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CALM, OUTDOOR, UNDERGROUND, chooseLoop, rankOf } from '../../src/audio/ambience.ts';
import { hillBetween } from '../../src/audio/buildings.ts';
import { EchoMaker, EchoUnit, echoLength, onePole } from '../../src/audio/echo.ts';
import { Rooms, contains, echoWeight, placeZone } from '../../src/audio/rooms.ts';
import type { SoundFiles } from '../../src/audio/soundFiles.ts';
import { GROUND, GroundSurface } from '../../src/audio/surface.ts';
import type { AmbientEntry, Echo, EchoZone, SoundWorld } from '../../src/audio/types.ts';
import { NO_WATER, type GroundData } from '../../src/replay/groundTypes.ts';
import type { DecorPlacement } from '../../src/replay/types.ts';

const RATE = 48000;
const ROOM: Echo = {
  room: -600, roomHF: 0, roomLF: 0, decayTime: 1.5, decayHFRatio: 1, reflections: -10000, reflectionsDelay: 0.02, reverb: -400, reverbDelay: 0.01,
  HFReference: 5000, LFReference: 250,
};

function answer(echo: Echo): Float32Array {
  const maker = new EchoMaker(echo, RATE);
  while (!maker.step());
  return maker.sides[0];
}

function power(data: Float32Array, from: number, to: number): number {
  let sum = 0;
  for (let i = Math.round(from * RATE); i < Math.min(data.length, Math.round(to * RATE)); i++) sum += data[i] ** 2;
  return sum;
}

test('an echo has the power, the start, and the decay of its room', () => {
  const data = answer(ROOM);
  assert.equal(data.length, Math.ceil(echoLength(ROOM) * RATE));
  assert.ok(Math.abs(10 * Math.log10(power(data, 0, 9)) + 10) < 0.6, 'room and reverb together give -10 dB');
  assert.ok(power(data, 0, 0.029) < 1e-6);
  // 60 dB in 1.5 s are 20 dB in half a second.
  const fall = 10 * Math.log10(power(data, 0.1, 0.2) / power(data, 0.6, 0.7));
  assert.ok(Math.abs(fall - 20) < 1.5, String(fall));
});

test('high frequencies of an echo fall faster, and the first reflections come before it', () => {
  // The change from one sample to the next is strongest for the high frequencies.
  const bright = (data: Float32Array, from: number): number => {
    const change = data.map((value, i) => i ? value - data[i - 1] : 0);
    return power(change, from, from + 0.1) / power(data, from, from + 0.1);
  };
  const data = answer({ ...ROOM, decayHFRatio: 0.4 });
  assert.ok(bright(data, 0.5) < 0.5 * bright(data, 0.05));
  const early = answer({ ...ROOM, reflections: -400, reverbDelay: 0.05 });
  assert.ok(power(early, 0, 0.0195) === 0 && power(early, 0.0195, 0.0695) > 0.01);
});

test('a long echo gets ready piece by piece, comes back at once, and is silent after a seek', async () => {
  const convolvers: { buffer: { length: number } | null }[] = [], delays: { delayTime: { value: number } }[] = [];
  const into: unknown[] = [];
  const node = (): object => ({ gain: { value: 1, setTargetAtTime: () => {} }, connect: (to: unknown) => to, disconnect: () => {} });
  const context = {
    sampleRate: 1000, currentTime: 0, createGain: node, createBuffer: (_: number, length: number) => ({ length, copyToChannel: () => {} }),
    createConvolver: () => { const made = { ...node(), buffer: null }; convolvers.push(made); return made; },
    createDelay: () => { const made = { ...node(), delayTime: { value: 0 } }; delays.push(made); return made; },
  };
  const input = { connect: (to: unknown) => { into.push(to); return to; }, disconnect: (from: unknown) => { into.splice(into.indexOf(from), 1); } };
  const unit = new EchoUnit(context as unknown as BaseAudioContext, input as unknown as AudioNode, node() as AudioNode);
  const hall = [{ name: 'hall', echo: { ...ROOM, decayTime: 1.5 }, weight: 1 }];
  const seconds = echoLength(hall[0].echo), pieces = Math.ceil(seconds / 0.5);
  assert.ok(pieces > 2);
  unit.set(hall);
  await new Promise(done => { setTimeout(done, 30); });
  for (let i = 1; i <= pieces + 2; i++) { unit.set(hall); assert.equal(convolvers.length, Math.min(i, pieces)); }
  assert.deepEqual(delays.map(({ delayTime }) => delayTime.value), Array.from({ length: pieces - 1 }, (_, i) => (i + 1) / 2));
  assert.equal(convolvers.reduce((sum, { buffer }) => sum + (buffer?.length ?? 0), 0), Math.ceil(seconds * 1000));
  // Outside, it rings out and then costs nothing. Inside again, its pieces are still there.
  unit.set([]);
  assert.equal(into.length, 1);
  context.currentTime = 10;
  unit.set([]);
  assert.equal(into.length, 0);
  unit.set(hall);
  assert.deepEqual([into.length, convolvers.length], [1, pieces]);
  unit.clear();
  assert.deepEqual([into.length, unit.active], [0, 0]);
  unit.set(hall);
  assert.equal(convolvers.length, pieces + 1, 'its old pieces still hold sounds');
});

test('a filter leaves the wanted level at its frequency', () => {
  const angle = 2 * Math.PI * 5000 / RATE;
  for (const gain of [0.9, 0.5, 0.1]) {
    const a = onePole(gain, Math.cos(angle));
    assert.ok(Math.abs((1 - a) / Math.sqrt(1 - 2 * a * Math.cos(angle) + a * a) - gain) < 1e-6);
  }
});

const ZONE: EchoZone = {
  at: [2, 0, 0], min: 4, max: 8, echo: 'hall', place: [1, 0, 0, 0, 1, 0, 0, 0, 1, 2, 0, 0], shape: { kind: 'box', center: [0, 0, 0], size: [20, 4, 6] },
};
// A quarter turn around the up axis, then 100 m along x.
const TURNED = [0, 0, -1, 0, 0, 1, 0, 0, 1, 0, 0, 0, 100, 0, 0, 1];

test('an echo is full in its middle, fades to its end, and stays inside of its collider', () => {
  const zone = placeZone(ZONE, ROOM, TURNED);
  assert.deepEqual(zone.at.map(Math.round), [100, 0, -2]);
  assert.equal(echoWeight(zone, [100, 0, -2]), 1);
  assert.equal(echoWeight(zone, [100, 0, 4]), 0.5);
  assert.equal(echoWeight(zone, [100, 0, 6.1]), 0);
  assert.equal(echoWeight(zone, [104, 0, -2]), 0, 'the box is 6 m wide');
  assert.ok(contains({ kind: 'capsule', center: [0, 0, 0], radius: 1, height: 6, axis: 2 }, 0, 0.5, 2.5));
  assert.ok(!contains({ kind: 'capsule', center: [0, 0, 0], radius: 1, height: 6, axis: 2 }, 0, 2.5, 0));
  assert.ok(contains({ kind: 'sphere', center: [1, 0, 0], radius: 1 }, 1.9, 0, 0));
});

test('the prefabs near the listener load their echoes, and a new map forgets them', async () => {
  const asked: string[] = [];
  const files = { json: (name: string) => { asked.push(decodeURIComponent(name)); return Promise.resolve({ '#7': { echoes: { hall: ROOM }, zones: [ZONE] } }); } } as unknown as SoundFiles;
  const place = (prefabId: number, x: number): DecorPlacement => ({ prefabId, position: [-x, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] });
  const world = { landmarks: [place(7, 100), place(8, 5000)], landmark: () => TURNED } as unknown as { landmarks: DecorPlacement[] } & SoundWorld;
  const rooms = new Rooms(world, files);
  assert.equal(rooms.at([100, 0, -2], 0).length, 0);
  await Promise.resolve();
  assert.deepEqual(asked, ['reverb/#7']);
  assert.deepEqual(rooms.at([100, 0, -2], 50).map(({ name, weight }) => [name, weight]), [['hall', 1]]);
  world.landmarks = [];
  assert.equal(rooms.at([100, 0, -2], 100).length, 0);
});

test('a hill is in the way, and the ground above two places in a tunnel is not', () => {
  const ground = (x: number): number => Math.abs(x) < 10 ? 20 : 0;
  assert.ok(hillBetween(ground, [-30, 2, 0], [30, 2, 0]));
  assert.ok(!hillBetween(ground, [-30, 2, 0], [-12, 2, 0]));
  assert.ok(!hillBetween(ground, [-30, 40, 0], [30, 40, 0]));
  assert.ok(!hillBetween(ground, [-30, -8, 0], [30, -8, 0]));
  assert.ok(hillBetween(ground, [-30, 2, 0], [-20, -8, 0]));
});

const entry = (name: string, changes: Partial<AmbientEntry> = {}): AmbientEntry =>
  ({ sounds: [name], pause: [15, 30], biomes: -1, ground: -1, hours: [[0, 0, 0, 0], [24, 0, 0, 0]], rain: [0, 1], wind: [0, 1], snow: [0, 1], waves: [0, 10], ...changes });

test('the loop with the highest rank for biome, ground, hour, and wind plays, and the last of equals', () => {
  const field = entry('field'), breeze = entry('breeze', { wind: [0.33, 0.66] }), beach = entry('beach', { ground: GROUND.beach });
  const night = entry('crickets', { hours: [[0, 1, 0, null], [3, -10, null, null], [20, 1, null, 0], [24, 1, 0, 0]] }), cave = entry('cave', { place: UNDERGROUND, hours: [[0, 1, 0, 0]] });
  const list = [field, breeze, beach, night, cave];
  const spot = { biome: 2, ground: GROUND.field as number, place: OUTDOOR as number };
  const name = (at = spot, weather = CALM): string | undefined => chooseLoop(list, at, weather)?.sounds[0];
  assert.equal(name(), 'field');
  assert.equal(name(spot, { ...CALM, wind: 0.5 }), 'breeze');
  assert.equal(name({ ...spot, ground: GROUND.beach }), 'beach');
  assert.equal(name(spot, { ...CALM, hour: 22 }), 'crickets');
  assert.equal(name({ ...spot, place: UNDERGROUND }), 'cave');
  assert.equal(rankOf(entry('snow', { biomes: 8 }), spot, CALM), null);
});

test('the map tells sea, shore, forest, and biome', () => {
  // Four by four cells of 25 m: the sea in the west, and sand next to it.
  const side = 4, water = new Int16Array(side * side).fill(NO_WATER), heights = new Int16Array(side * side).fill(5);
  const splat0 = new Uint8Array(side * side * 4), splat1 = new Uint8Array(side * side * 4), biome = new Uint8Array(side * side * 4);
  for (let row = 0; row < side; row++) for (let column = 0; column < side; column++) {
    const at = row * side + column;
    if (column === 0) { water[at] = 0; heights[at] = -10; }
    if (column < 2) splat0[at * 4 + 2] = 255; else splat1[at * 4 + 1] = 255;
    biome[at * 4 + (row < 2 ? 1 : 3)] = 255;
  }
  const surface = new GroundSurface({
    worldSize: 100, heightScale: 1, heightOffset: 0, heightSide: side, heights, splatSide: side, splat0, splat1, biomeSide: side, biome, waterSide: side, water, paths: [],
  } satisfies GroundData);
  assert.ok(surface.groundAt(-45, 0) & GROUND.ocean);
  assert.ok(surface.groundAt(-20, 0) & GROUND.beach);
  assert.ok(surface.groundAt(20, 0) & GROUND.forest);
  assert.equal(surface.groundAt(20, 0) & GROUND.oceanside, 0);
  assert.equal(surface.biomeAt(0, -30), 2);
  assert.equal(surface.biomeAt(0, 30), 8);
});
