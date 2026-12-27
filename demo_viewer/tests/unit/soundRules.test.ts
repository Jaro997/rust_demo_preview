import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pieceEffect, upgradeEffect } from '../../src/audio/breaking.ts';
import { Buildings, blockShape, doorShape, soundSpot, wallBetween } from '../../src/audio/buildings.ts';
import { Agenda, SoundClock } from '../../src/audio/clock.ts';
import { VOLUME_POWER, curveAt, levelAt, volumeLevel } from '../../src/audio/curve.ts';
import { engineLevel } from '../../src/audio/entitySounds.ts';
import { FOOT_TIMES, strideAt, type Stride } from '../../src/audio/gait.ts';
import { browserMakeup, duckedBy, gameVolumes } from '../../src/audio/mixer.ts';
import { Seeded, textSeed } from '../../src/audio/random.ts';
import { Rocks } from '../../src/audio/rocks.ts';
import { GroundSurface } from '../../src/audio/surface.ts';
import type { SoundWorld, SourceShape } from '../../src/audio/types.ts';
import { NO_WATER, type GroundData } from '../../src/replay/groundTypes.ts';
import type { DecorPlacement, EntityState, Vec3 } from '../../src/replay/types.ts';

const near = (value: number, wanted: number, slack = 1e-6): void => assert.ok(Math.abs(value - wanted) <= slack, `${value} is not ${wanted}`);

test('a curve goes through its keys with their slopes, and holds its ends', () => {
  const line = [[0, 1, -1, -1], [1, 0, -1, -1]] as const;
  near(curveAt(line, 0.25), 0.75);
  near(curveAt(line, -1), 1);
  near(curveAt(line, 5), 0);
  near(curveAt([[0, 0, 0, 0], [1, 1, 0, 0]], 0.25), 0.15625);
  near(curveAt([[0, 3, null, null], [1, 5, null, null]], 0.9), 3);
  near(curveAt([], 0.5), 1);
});

test('a level follows the curve of the source over the distance', () => {
  const shape: SourceShape = { min: 3, max: 60, volume: 0.5, rolloff: [[0, 1, -1, -1], [1, 0, -1, -1]], blend: null, spread: null };
  near(levelAt(shape, 30), 0.5);
  near(levelAt(shape, 90), 0);
  near(levelAt({ ...shape, rolloff: null }, 6), 0.5);
  near(levelAt({ ...shape, rolloff: null }, 1), 1);
  near(20 * Math.log10(volumeLevel(0.5)), -10, 0.01);
  near(VOLUME_POWER, 1.66096, 1e-5);
});

test('random numbers depend on the seed only', () => {
  const random = new Seeded();
  const first = [random.seed(7).next(), random.next()];
  assert.deepEqual([random.seed(7).next(), random.next()], first);
  assert.notEqual(random.seed(8).next(), first[0]);
  let sum = 0;
  for (let i = 0; i < 2000; i++) sum += random.seed(i).next();
  near(sum / 2000, 0.5, 0.03);
  assert.notEqual(textSeed('1:0'), textSeed('2:0'));
});

test('the sound clock keeps the distances of shots although the audio clock moves in steps', () => {
  const clock = new SoundClock();
  let first = 0;
  for (let frame = 0; frame < 200; frame++) {
    const ms = frame * 16;
    clock.sync(ms, 5 + Math.floor(ms / 21.3) * 0.0213, 1);
    if (frame === 100) first = clock.at(ms + 50);
  }
  near(clock.at(199 * 16 + 50) - first, 99 * 0.016, 0.004);
  clock.sync(90_000, 9, 2);
  near(clock.at(91_000), 9.5);
});

test('the agenda runs tasks when their time comes, and new ones later', () => {
  const agenda = new Agenda(), done: string[] = [];
  agenda.add(100, () => { done.push('a'); agenda.add(100, () => done.push('c')); });
  agenda.add(200, () => done.push('b'));
  agenda.run(99);
  assert.deepEqual(done, []);
  agenda.run(150);
  assert.deepEqual(done, ['a']);
  agenda.run(200);
  assert.deepEqual(done, ['a', 'b', 'c']);
});

test('the movement that shows and its pace follow the speed', () => {
  const out: Stride = { seconds: 1, clip: null, share: 0 };
  assert.equal(strideAt('jog', 0, 0, out).clip, null);
  assert.equal(strideAt('jog', 2.7, 0, out).clip, '3p_jog_N');
  near(out.seconds, 0.733, 0.001);
  assert.equal(strideAt('jog', 5.5, 0, out).clip, '3p_sprint');
  near(out.seconds, 0.533, 0.001);
  assert.equal(strideAt('jog', 1.7, 0, out).clip, '3p_jog_N');
  near(out.seconds, 0.733 / 0.75, 0.001);
  assert.equal(strideAt('jog', 0, -2.7, out).clip, '3p_jog_W');
  assert.equal(strideAt('jog', -2.7, 0, out).clip, '3p_jog_S');
  assert.equal(strideAt('relaxed', 1, 0, out).clip, '3p_walk_N');
  for (const { seconds, downs } of Object.values(FOOT_TIMES)) for (const [at] of downs) assert.ok(at >= 0 && at <= seconds);
});

function block(entity: string, x: number, y: number, z: number, turn: number, grade: number): EntityState {
  return { entity, components: { network: { prefabId: 1, group: 0 }, building: { modelId: null, grade, beingDemolished: null },
    transform: { position: [x, y, z], rotation: [0, turn, 0] } as EntityState['components']['transform'] } };
}

test('sounds of slow pictures wait, keep their distances, and catch up slowly', () => {
  const clock = new SoundClock();
  clock.sync(1000, 5, 1);
  clock.cover(1000, 5.01);
  near(clock.at(1100), 5.1);
  // A picture of 0.3 s: what happened in it is known only now.
  clock.cover(1000, 5.3);
  assert.ok(clock.at(1000) >= 5.3);
  near(clock.at(1200) - clock.at(1000), 0.2);
  clock.cover(1000, 9);
  near(clock.at(1000), 5.5);
  for (let ms = 1000; ms < 15_000; ms += 20) clock.sync(ms, 4 + ms / 1000, 1);
  near(clock.at(15_000), 19);
});

test('the block under the feet gives its material', () => {
  const buildings = new Buildings();
  buildings.see(block('a:0', 10, 5, 10, 0, 2), 'foundation');
  buildings.see(block('b:0', 10, 8, 10, 30, 3), 'floor');
  buildings.see(block('c:0', 11.5, 5, 10, 90, 1), 'foundation.triangle');
  assert.equal(buildings.under(10.5, 5.02, 9.2), 'rock');
  assert.equal(buildings.under(10.5, 8.05, 9.5), 'metal');
  assert.equal(buildings.under(12.5, 5, 10), 'wood');
  assert.equal(buildings.under(13.9, 5, 11.2), null);
  assert.equal(buildings.under(10, 6.5, 10), null);
  buildings.see(block('a:0', 10, 5, 10, 0, 4), 'foundation');
  assert.equal(buildings.under(10.5, 5.02, 9.2), 'metal');
  buildings.remove('a:0');
  assert.equal(buildings.under(9, 5, 9.2), null);
  assert.equal(blockShape('wall.frame'), null);
  assert.equal(blockShape('stairs.l'), 'box');
});

test('a wall is between two places, also when it is turned, and a frame is not', () => {
  const buildings = new Buildings();
  buildings.see(block('a:0', 0, 0, 0, 0, 2), 'wall');
  assert.ok(buildings.between(-3, 1, 0, 3, 1, 0));
  assert.ok(!buildings.between(-3, 1, 4, 3, 1, 4));
  assert.ok(!buildings.between(-3, 4, 0, 3, 4, 0));
  buildings.clear();
  buildings.see(block('b:0', 0, 0, 0, 90, 2), 'wall');
  assert.ok(buildings.between(0.5, 1, -20, 0.5, 1, 20));
  assert.ok(!buildings.between(-3, 1, 0.5, 3, 1, 0.5));
  buildings.see(block('c:0', 30, 3, 0, 0, 2), 'floor');
  assert.ok(buildings.between(30, 1, 0, 30, 5, 1));
});

test('one hears through a doorway, a window, and an open door, but not through a closed one', () => {
  const buildings = new Buildings();
  const door = (open: boolean): EntityState => ({ ...block('d:0', 0, 0, 0, 0, 0), components: { ...block('d:0', 0, 0, 0, 0, 0).components, building: undefined, flags: { entity: open ? 8 : 0 } } } as unknown as EntityState);
  buildings.see(block('a:0', 0, 0, 0, 0, 2), 'wall.doorway');
  assert.ok(!buildings.between(-3, 1, 0, 3, 1, 0));
  assert.ok(buildings.between(-3, 1, 1, 3, 1, 1));
  assert.ok(buildings.between(-3, 2.5, 0, 3, 2.5, 0));
  buildings.door(door(false), 'door.hinged.metal');
  assert.ok(buildings.between(-3, 1, 0, 3, 1, 0));
  buildings.door(door(true), 'door.hinged.metal');
  assert.ok(!buildings.between(-3, 1, 0, 3, 1, 0));
  buildings.clear();
  buildings.door(door(true), 'door.double.hinged.toptier');
  assert.ok(!buildings.between(-3, 1, 1, 3, 1, 1));
  assert.ok(buildings.between(-3, 2.5, 1, 3, 2.5, 1));
  buildings.door(door(false), 'door.double.hinged.toptier');
  assert.ok(buildings.between(-3, 1, 1, 3, 1, 1));
  assert.equal(doorShape('wall.frame.garagedoor'), 'full');
  assert.equal(doorShape('wall.frame.fence.gate'), null);
  assert.equal(doorShape('doorcontroller.deployed'), null);
});

test('a thing on a floor and the sound of a door are not behind them', () => {
  const buildings = new Buildings(), out: Vec3 = [0, 0, 0];
  buildings.see(block('a:0', 0, 0, 0, 0, 2), 'floor');
  buildings.see(block('b:0', 10, 0, 0, 0, 2), 'wall');
  const hidden = (ear: Vec3, place: Vec3): boolean => wallBetween(buildings, ear, soundSpot(ear, place, out));
  assert.ok(!hidden([0, 2, 0], [0, 0, 1]));
  assert.ok(hidden([0, -2, 0], [0, 0, 1]));
  assert.ok(!hidden([-5, 1, 0], [-10, 0, 0]));
  assert.ok(!hidden([-15, 1, 0], [-10, 0, 0]));
  assert.ok(hidden([-15, 1, 0], [-5, 0, 0]));
});

test('the volumes of the game are used, and never more than all', () => {
  assert.deepEqual(gameVolumes({ master: 0.17, game: 0.47, voices: 5 }), { master: 0.17, game: 0.47, voices: 1 });
  assert.equal(gameVolumes(null).game, 1);
  near(20 * Math.log10(gameVolumes(null).master), -10, 0.01);
});

test('the ground is what weighs most, and a road is hard', () => {
  const splat0 = new Uint8Array(4 * 4 * 4), splat1 = new Uint8Array(4 * 4 * 4);
  for (let i = 0; i < 16; i++) { splat0[i * 4 + 1] = 100; splat1[i * 4 + 3] = i === 15 ? 155 : 20; }
  const ground = {
    worldSize: 400, heightScale: 1, heightOffset: 0, heightSide: 0, heights: new Int16Array(0), splatSide: 4, splat0, splat1,
    biomeSide: 0, biome: new Uint8Array(0), waterSide: 2, water: new Int16Array([5, NO_WATER, 5, 5]),
    paths: [{ kind: 'road', width: 6, tier: 1, loop: false, nodes: new Float32Array([-50, 0, 0, 50, 0, 0]) }],
  } as GroundData;
  const surface = new GroundSurface(ground);
  assert.equal(surface.at(-150, -150), 'snow');
  assert.equal(surface.at(150, 150), 'gravel');
  assert.equal(surface.at(0, 1), 'concrete');
  assert.equal(surface.at(0, 9), 'snow');
  assert.equal(surface.waterAt(-199, -199), 5);
  assert.equal(surface.waterAt(199, -199), null);
});

test('the loops of an engine fade in and out with its turns', () => {
  const loop = { start: 100, full: 200, fade: 300, stop: 400 };
  assert.deepEqual([50, 150, 250, 350, 450].map(turns => engineLevel(turns, loop)), [0, 0.5, 1, 0.5, 0]);
});

test('the world gets quieter while explosions are louder than the threshold', () => {
  assert.equal(duckedBy(-60, -27.6, 1.86, 2.6), 0);
  near(duckedBy(-7.6, -27.6, 1.86, 2.6), 20 * (1 - 1 / 1.86));
  near(duckedBy(-27.6, -27.6, 1.86, 2.6), (1 - 1 / 1.86) * 1.3 ** 2 / 5.2);
  near(browserMakeup(-3, 20), 1.71);
});

test('the pieces of a broken entity sound like its grade or its material', () => {
  const folder = 'assets/bundled/prefabs/fx/building/';
  assert.equal(pieceEffect('wall', 2, []), `${folder}stone_gib.prefab`);
  assert.equal(pieceEffect('door.hinged.metal', null, ['cloth', 'metal']), `${folder}metal_sheet_gib.prefab`);
  assert.equal(pieceEffect('bush', null, ['grass']), null);
  assert.equal(pieceEffect('rocket_basic', null, ['metal']), null);
});

test('a block that gets a better grade tells it, also one of twigs, whose grade the demo leaves out', () => {
  const buildings = new Buildings();
  const row = (grade: number | null): EntityState => ({ entity: '9:0', components: { network: { prefabId: 1 }, building: { modelId: null, grade, beingDemolished: null } } } as unknown as EntityState);
  assert.equal(buildings.see(row(null), 'wall'), null);
  assert.equal(buildings.see(row(null), 'wall'), null);
  assert.equal(buildings.see(row(2), 'wall'), 2);
  assert.equal(buildings.see(row(2), 'wall'), null);
  assert.equal(buildings.see(row(1), 'wall'), null);
  buildings.remove('9:0');
  assert.equal(buildings.see(row(3), 'wall'), null, 'a block that comes into range is not new');
  assert.equal(upgradeEffect(4), 'assets/bundled/prefabs/fx/build/promote_toptier.prefab');
  assert.equal(upgradeEffect(0), null);
  assert.equal(pieceEffect('wall', null, []), 'assets/bundled/prefabs/fx/building/thatch_gib.prefab');
});

test('twig blocks break like thatch, and things in their frames like their material', () => {
  const folder = 'assets/bundled/prefabs/fx/building/';
  for (const name of ['foundation.triangle', 'floor.triangle.frame', 'wall.doorway', 'roof', 'block.stair.ushape']) assert.equal(pieceEffect(name, null, ['metal']), `${folder}thatch_gib.prefab`);
  assert.equal(pieceEffect('wall.frame.garagedoor', null, ['metal']), `${folder}metal_sheet_gib.prefab`);
});

test('the rocks and caves of the map have their own material', () => {
  const place = (prefabId: number, x: number, z: number, scale = 1): DecorPlacement => ({ prefabId, position: [x, 0, z], rotation: [0, 0, 0], scale: [scale, scale, scale] }) as unknown as DecorPlacement;
  const names = ['cliff_hills_mid_a', 'iceberg_2', 'cave_medium_hard', 'airfield_1'];
  const world = { landmarks: [place(0, 1556, 437, 1.5), place(1, -900, 900), place(2, 0, 0), place(3, 300, 300)], prefabName: (id: number) => names[id] };
  const rocks = new Rocks(world as unknown as SoundWorld);
  assert.equal(rocks.at(1558, 454), 'rock');
  assert.equal(rocks.at(1558, 480), null);
  assert.equal(rocks.at(-950, 950), 'snow');
  assert.equal(rocks.at(10, 10), null);
  assert.equal(rocks.at(10, 10, true), 'rock');
  assert.equal(rocks.at(300, 300), null);
  world.landmarks = [];
  assert.equal(rocks.at(1558, 454), null);
});
