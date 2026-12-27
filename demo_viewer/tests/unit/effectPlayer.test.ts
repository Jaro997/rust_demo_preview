import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { BROKEN } from '../../src/replay/effects.ts';
import { chance, valueAt } from '../../src/scene/effects/curves.ts';
import { parseEffectFile, type EffectFile, type ParticleSystem } from '../../src/scene/effects/effectFile.ts';
import { EffectPlayer, type PlayOptions } from '../../src/scene/effects/effectPlayer.ts';
import { breakEffect, ruleOf } from '../../src/scene/effects/entityRules.ts';
import { ROW } from '../../src/scene/effects/particleLook.ts';
import { MAX_DRAWN, NUMBERS, ParticleDraw } from '../../src/scene/effects/particleDraw.ts';
import { pieceGeometry } from '../../src/scene/effects/debris.ts';
import { SceneEffects, type EffectWorld } from '../../src/scene/effects/sceneEffects.ts';
import { selectParts } from '../../src/scene/effects/switches.ts';
import { shareFor } from '../../src/scene/effects/smokeLayer.ts';
import { BEHIND, IN_FRONT, placesOf } from '../../src/scene/effects/smokeOrder.ts';
import { SystemRun, type Surroundings } from '../../src/scene/effects/systemRun.ts';
import { flightAt } from '../../src/scene/effects/tracers.ts';
import { Trail } from '../../src/scene/effects/trail.ts';
import { CullView } from '../../src/scene/cullView.ts';
import type { AdvanceDelta, EffectEvent, SignalEvent, EntityState, Snapshot } from '../../src/replay/types.ts';

function system(change: Partial<ParticleSystem> = {}): ParticleSystem {
  return {
    path: '', active: true, look: 0, position: [0, 0, 0], axes: [1, 0, 0, 0, 1, 0, 0, 0, 1], shapeScale: [1, 1, 1], scale: [1, 1, 1],
    duration: 1, loop: false, auto: true, delay: 0, speed: 1, world: true, max: 1000, life: 1, startSpeed: 4, size: [0.5], rotation: [0], turnBack: 0,
    color: { line: [[1, 1, 1, 1]] }, gravity: 0, rate: 0, rateDistance: 0, bursts: [{ time: 0, count: 10, cycles: 1, interval: 0.01, chance: 1 }],
    shape: { kind: 0, angle: 25, length: 5, radius: 0.5, thickness: 1, ring: 0, arc: 360, arcMode: 0, radiusMode: 0, position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1], randomDirection: 0, outward: 0, randomPosition: 0 },
    draw: { mode: 0, align: 0, length: 0, speedLength: 0, pivot: [0, 0, 0], flip: [0, 0, 0], maxSize: 10, order: 0, depth: 0, facing: 0 },
    ...change,
  };
}
const LOOK = { name: 'test', shader: 'Standard', color: [1, 1, 1, 1], tint: [1, 1, 1, 1], glow: [0, 0, 0], strength: 1, glowScale: 1, highlight: 1, soft: 0, cutoff: 0 };
const file = (systems: ParticleSystem[], more: Partial<EffectFile> = {}): object => ({ systems, looks: [LOOK], solids: [], lamps: [], streaks: [], bodies: [], ...more });
const still: Surroundings = { moving: false, scale: 1, walls: [], place: (_, out) => { out.identity(); } };

/** Files from a table; everything arrives at once. */
function source(files: Record<string, object>): { asked: string[]; file(path: string): Promise<ArrayBuffer> } {
  const asked: string[] = [];
  return {
    asked,
    file: path => {
      asked.push(path);
      const found = files[decodeURIComponent(path).replace(/^effect\//, '')];
      return found ? Promise.resolve(new TextEncoder().encode(JSON.stringify(found)).buffer) : Promise.reject(new Error('missing'));
    },
  };
}
const settle = async (): Promise<void> => { for (let i = 0; i < 20; i++) await Promise.resolve(); await new Promise(done => { setTimeout(done, 0); }); };

function eye(far: number): { camera: THREE.PerspectiveCamera; view: CullView } {
  const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 5000), view = new CullView();
  camera.position.set(0, 0, far);
  view.update(camera, 1000, 0);
  return { camera, view };
}
const drawn = ({ draw }: EffectPlayer): number[] => [...draw.data.subarray(0, draw.count * NUMBERS)];

test('curves give a fixed, a random, and a changing value', () => {
  assert.equal(valueAt(3, 0.5, 0.5), 3);
  assert.equal(valueAt([2, 4], 0, 0.5), 3);
  assert.equal(valueAt({ line: [0, 10] }, 0.25, 0), 2.5);
  assert.equal(chance(7, 3), chance(7, 3));
  assert.notEqual(chance(7, 3), chance(8, 3));
});

test('an effect file must fit together, and oven flames are on', () => {
  assert.throws(() => parseEffectFile(JSON.stringify(file([system({ look: 4 })]))), /invalid effect file/);
  const [flame, other] = parseEffectFile(JSON.stringify(file([system({ active: false, path: 'fire_instant_stop/Flame' }), system({ active: false, path: 'Old' })]))).systems;
  assert.equal(flame.active, true);
  assert.equal(other.active, false);
});

test('a system reaches the same state in any number of steps', () => {
  const play = (times: number[]): number[] => {
    const run = new SystemRun(system({ rate: 30, gravity: 1 }), 5, still);
    SystemRun.start([run]);
    for (const time of times) run.advance(time);
    return [...run.data.subarray(0, run.count * 24)];
  };
  const slow = Array.from({ length: 80 }, (_, i) => i * 0.01);
  assert.deepEqual(play([...slow, 0.8]), play([0.8]));
  assert.notDeepEqual(play([0.4]), play([0.8]));
});

test('particles end after their life, and a stopped loop starts no more', () => {
  const run = new SystemRun(system({ loop: true, rate: 100, bursts: [], life: 0.2 }), 1, still);
  SystemRun.start([run]);
  run.advance(1);
  assert.ok(run.count >= 18 && run.count <= 28, String(run.count));
  run.stop(1);
  run.advance(1.5);
  assert.equal(run.count, 0);
});

test('a jump in time shows what playing up to it shows', async () => {
  const files = source({ 'a.prefab': file([system({ rate: 40 })]) }), { camera, view } = eye(8);
  const make = (): EffectPlayer => {
    const player = new EffectPlayer(files, () => undefined, () => {});
    player.catchUpMs = Infinity;
    player.play('a.prefab', { tMs: 1000, seed: 9, at: { position: [0, 0, 0], normal: [0, 1, 0] } });
    player.update(1000, camera, view, true);
    return player;
  };
  const played = make(), jumped = make();
  await settle();
  for (let ms = 1000; ms <= 1500; ms += 16) played.update(ms, camera, view, false);
  played.update(1500, camera, view, false);
  jumped.update(1500, camera, view, false);
  assert.ok(played.drawn > 10);
  assert.deepEqual(drawn(played), drawn(jumped));
  // A pause needs no new picture.
  assert.equal(played.update(1500, camera, view, false), false);
  // It ends, and the last picture without it is still drawn once.
  assert.equal(played.update(9000, camera, view, false), true);
  assert.equal(played.drawn, 0);
  assert.equal(played.active, 0);
  assert.equal(played.update(9100, camera, view, false), false);
});

test('a far effect has fewer and larger particles, and then none', async () => {
  const files = source({ 'a.prefab': file([system({ bursts: [{ time: 0, count: 400, cycles: 1, interval: 1, chance: 1 }] })]) });
  const counts: number[] = [];
  for (const far of [6, 60, 400, 4000]) {
    const player = new EffectPlayer(files, () => undefined, () => {}), { camera, view } = eye(far);
    player.catchUpMs = Infinity;
    player.play('a.prefab', { tMs: 0, seed: 1, at: { position: [0, 0, 0], normal: null } });
    player.update(300, camera, view, true);
    await settle();
    player.update(300, camera, view, false);
    counts.push(player.drawn);
  }
  assert.ok(counts[0] > counts[1] && counts[1] > counts[2] && counts[2] > 0, counts.join());
  assert.equal(counts[3], 0);
});

test('a far effect works out fewer particles, and coming closer shows the same as staying close', async () => {
  const files = source({ 'a.prefab': file([system({ loop: true, rate: 300, bursts: [] })]) });
  const play = async (first: number): Promise<{ far: number; near: number[] }> => {
    const player = new EffectPlayer(files, () => undefined, () => {}), start = eye(first), near = eye(4);
    player.catchUpMs = Infinity;
    const live = (): number => [...(player as unknown as { playing: Set<{ live: number }> }).playing][0].live;
    player.play('a.prefab', { tMs: 0, seed: 1, at: { position: [0, 0, 0], normal: null } });
    player.update(1500, start.camera, start.view, true);
    await settle();
    player.update(1500, start.camera, start.view, true);
    const far = live();
    player.update(1500, near.camera, near.view, true);
    return { far, near: drawn(player) };
  };
  const away = await play(150), close = await play(4);
  assert.ok(away.far < close.far / 3, `${away.far} ${close.far}`);
  assert.deepEqual(away.near, close.near);
});

test('flames go with the oven that is cut away, and what a player holds stays', async () => {
  const files = source({ 'a.prefab': file([system({ loop: true, rate: 300, bursts: [] })]) }), { camera, view } = eye(10);
  const count = async (options: Partial<PlayOptions>, cut: number): Promise<number> => {
    const player = new EffectPlayer(files, () => undefined, () => {});
    player.catchUpMs = Infinity;
    player.play('a.prefab', { tMs: 0, seed: 1, now: true, place: out => { out.identity(); return true; }, ...options });
    view.update(camera, 1000, 0, cut);
    player.update(500, camera, view, true);
    await settle();
    player.update(500, camera, view, true);
    return player.drawn;
  };
  assert.ok(await count({}, 0) > 0);
  assert.ok(await count({}, 9.8) > 0, 'just behind the cut');
  assert.equal(await count({}, 10.2), 0);
  assert.ok(await count({ guess: () => false }, 10.2) > 0);
});

test('many effects stay below the limit', async () => {
  const files = source({ 'a.prefab': file([system({ max: 1000, bursts: [{ time: 0, count: 500, cycles: 1, interval: 1, chance: 1 }] })]) });
  const player = new EffectPlayer(files, () => undefined, () => {}), { camera, view } = eye(10);
  player.catchUpMs = Infinity;
  for (let i = 0; i < 60; i++) player.play('a.prefab', { tMs: 0, seed: i, at: { position: [0, 0, -i], normal: null } });
  player.update(300, camera, view, true);
  await settle();
  for (let i = 0; i < 40; i++) player.update(300, camera, view, true);
  assert.ok(player.drawn > 1000 && player.drawn <= MAX_DRAWN, String(player.drawn));
  assert.equal(player.draw.texture.value.image.width, ROW);
  assert.equal(player.draw.draws, 1);
});

test('a place that moves carries local particles and leaves the others behind', async () => {
  const smoke = system({ rate: 30, bursts: [], loop: true, startSpeed: 0, life: 2, shape: undefined });
  const files = source({ 'world.prefab': file([smoke]), 'local.prefab': file([{ ...smoke, world: false }]) }), { camera, view } = eye(3);
  const widths = await Promise.all(['world.prefab', 'local.prefab'].map(async name => {
    const player = new EffectPlayer(files, () => undefined, () => {});
    player.catchUpMs = Infinity;
    player.play(name, { tMs: 0, seed: 1, place: (out, tMs) => { out.makeTranslation(tMs / 1000, 0, 0); return true; } });
    player.update(1000, camera, view, true);
    await settle();
    player.update(1000, camera, view, true);
    const xs = Array.from({ length: player.draw.count }, (_, i) => player.draw.data[i * NUMBERS]);
    return Math.max(...xs) - Math.min(...xs);
  }));
  assert.ok(widths[0] > 0.8, String(widths[0]));
  assert.ok(widths[1] < 1e-3, String(widths[1]));
});

test('nothing starts while the place is unknown', async () => {
  const files = source({ 'a.prefab': file([system()]) }), { camera, view } = eye(10);
  const player = new EffectPlayer(files, () => undefined, () => {});
  player.catchUpMs = Infinity;
  player.play('a.prefab', { tMs: 0, seed: 1, place: () => false });
  player.update(100, camera, view, true);
  await settle();
  player.update(200, camera, view, true);
  assert.equal(player.drawn, 0);
});

test('a bullet falls and slows down as in the game', () => {
  const start = new THREE.Vector3(0, 10, 0), velocity = new THREE.Vector3(300, 0, 0), out = new THREE.Vector3();
  flightAt(start, velocity, 0.6, 1, 0.5, out);
  assert.ok(Math.abs(out.x - 300 / 0.6 * (1 - Math.exp(-0.3))) < 1e-6);
  assert.ok(out.y < 10 && out.y > 8.7, String(out.y));
  flightAt(start, velocity, 0, 1, 0.5, out);
  assert.ok(Math.abs(out.y - (10 - 9.81 / 8)) < 1e-9);
});

test('the way of a rocket goes on before the first known place', () => {
  const trail = new Trail(), out = new THREE.Matrix4();
  assert.equal(trail.at(0, out), false);
  trail.add(1000, new THREE.Matrix4().makeTranslation(10, 0, 0));
  trail.add(1100, new THREE.Matrix4().makeTranslation(12, 0, 0));
  assert.ok(trail.at(900, out));
  assert.ok(Math.abs(out.elements[12] - 8) < 1e-5);
  trail.at(5000, out);
  assert.ok(Math.abs(out.elements[12] - 15) < 1e-5);
  assert.ok(Math.abs(trail.speed - 20) < 1e-5);
});

test('entities and broken parts have the effects of the game', () => {
  const row = (entity: number): EntityState => ({ entity: '1:0', components: { network: { prefabId: 1, group: null }, flags: { entity, player: null } } });
  assert.equal(ruleOf('rocket_launcher.entity'), null);
  assert.ok(ruleOf('rocket_basic')?.when(row(0)));
  assert.equal(ruleOf('chineselantern.deployed')?.when(row(0)), false);
  assert.equal(ruleOf('chineselantern.deployed')?.when(row(2)), true);
  // Its prefab says what its flags show.
  assert.ok(ruleOf('campfire')?.parts);
  const spots = (weakSpotHealths: number[]): RegExp | null | undefined => ruleOf('patrolhelicopter')?.parts?.({ entity: '1:0', components: { network: { prefabId: 1, group: null }, helicopter: { tiltRot: null, leftGunRot: null, rightGunRot: null, spotlightDir: null, weakSpotHealths } } }, 1).shown;
  assert.equal(spots([900, 500]), null);
  assert.ok(spots([0, 476])?.test('DamageEffects/Damage Main Heavy'));
  assert.ok(!spots([0, 476])?.test('DamageEffects/Damage Tail Light'));
  assert.equal(ruleOf('grenade.supplysignal.deployed')?.link, 'smokeEffectPrefab');
  assert.match(breakEffect('wall', 2)?.prefab ?? '', /stone_gib/);
  assert.match(breakEffect('floor.triangle', null)?.prefab ?? '', /thatch_gib/);
  assert.equal(breakEffect('wall.frame.shopfront', null), null);
  assert.match(breakEffect('door.hinged.metal', null)?.prefab ?? '', /metal_sheet_gib/);
  assert.equal(breakEffect('rocket_basic', null), null);
});

const FLASH = 'assets/prefabs/weapons/ak47u/effects/attack.prefab', QUIET = 'assets/prefabs/weapons/ak47u/effects/attack_silenced.prefab';
const WEAPON = file([], { links: { attackFX: FLASH, silencedAttack: QUIET } });
const NAMES: Record<number, string> = { 1: 'player', 2: 'ak47u.entity', 3: 'oilfiltersilencer.entity', 4: 'rocket_basic', 5: 'wall', 6: 'torch.entity', 7: 'minicopter.entity' };
const TORCH = file([system({ path: 'w/effects/flames', loop: true, rate: 20, bursts: [] })], { switches: [{ flag: 2, shows: ['w/effects'], hides: [] }] });
const COPTER = file([
  system({ path: 'fx/Damage Medium/Smoke', auto: false, loop: true, rate: 20, bursts: [] }), system({ path: 'fx/Damage Heavy/Flames', auto: false, loop: true, rate: 20, bursts: [] }),
  system({ path: 'ground/RotorWash', auto: false, loop: true, rate: 20, bursts: [] }),
], { health: 750 });
const STONE = 'assets/bundled/prefabs/fx/building/stone_gib.prefab';
const entity = (key: string, prefabId: number, more: Partial<EntityState['components']> = {}): EntityState => ({ entity: key, components: { network: { prefabId, group: null }, ...more } });
const event = (change: Partial<EffectEvent>): EffectEvent => ({
  tMs: 1000, seq: 1, prefabId: 9, prefab: FLASH, type: 0, position: [0, 0, 0], normal: [0, 1, 0], scale: null, number: null, entity: null, local: null, bone: null, source: null, sourceSteamId: '7', ...change,
});

function stage(rows: EntityState[], children: Record<string, string[]> = {}): { effects: SceneEffects; files: ReturnType<typeof source>; step(tMs: number, change?: Partial<AdvanceDelta>): void } {
  const files = source({ [STONE]: file([system({ bursts: [], rateDistance: 2 })]), 77: { ...file([system()]), path: FLASH }, 2: WEAPON, 6: TORCH, 7: COPTER, 4: file([system({ loop: true, rate: 20 })]), [FLASH]: file([system()]), [QUIET]: file([system()]), 'broken/5.2': file([], PIECES) });
  const effects = new SceneEffects(files, id => NAMES[id] ?? null, () => undefined, () => {}, () => null);
  effects.player.catchUpMs = Infinity;
  const world: EffectWorld = {
    row: key => rows.find(row => row.entity === key), nativePose: () => new THREE.Matrix4(), childrenOf: key => children[key] ?? [],
    playerView: () => ({ eye: [0, 1.6, 0], direction: [0, 0, 1] }),
  };
  const { camera, view } = eye(10);
  const base: Snapshot = { tMs: 900, afterSeq: 0, entities: rows, chat: [], endpoints: [], activity: [], signals: [], effects: [] };
  effects.setWorld(world);
  effects.setSnapshot(base);
  return { effects, files, step: (tMs, change = {}) => {
    effects.applyDelta({ tMs, afterSeq: 1, changed: [], removed: [], chat: [], endpoints: [], activity: [], signals: [], effects: [], ...change }, tMs);
    effects.update(camera, view, true);
  } };
}
test('the switches of a prefab say what shows', () => {
  const parts = { switches: [
    { flag: 2, shows: ['on'], hides: ['idle'] }, { flag: 512, without: 2, shows: ['bad'], hides: [] }, { flag: 12, any: true, shows: ['any/deep'], hides: [] },
  ], off: ['on', 'any/deep/spare'] };
  const made = parseEffectFile(JSON.stringify(file([
    system({ path: 'on/a', active: false }), system({ path: 'idle' }), system({ path: 'bad/b', auto: false }), system({ path: 'any/deep/c' }), system({ path: 'any/deep/spare', active: false }), system({ path: 'other' }), system({ path: 'code/x', auto: false }),
  ], { ...parts, lamps: [{ path: 'on/lamp', active: false, position: [0, 0, 0], color: [1, 1, 1], intensity: 1, range: 5 }, { path: 'code/lamp', active: true, position: [0, 0, 0], color: [1, 1, 1], intensity: 1, range: 5 }] })));
  const shown = (flags: number, extra = {}): string => selectParts(made, flags, extra).key;
  assert.equal(shown(0), '1,5|1');
  assert.equal(shown(2), '0,5|0,1');
  assert.equal(shown(512), '1,2,5|1');
  assert.equal(shown(514), '0,5|0,1');
  assert.equal(shown(8), '1,3,5|1');
  assert.equal(shown(0, { groups: /^code$/ }), '1,5|');
  assert.equal(shown(0, { groups: /^code$/, shown: /^code$/, hidden: /other/ }), '1,6|1');
});

test('a torch burns in the hand while it is lit', async () => {
  const torch = (flags: number): EntityState => entity('40:0', 6, { parent: { networkId: '10', entity: '10:0', bone: 1 }, flags: { entity: flags, player: null } });
  const rows = [SHOOTER[0], torch(1024)], { effects, step } = stage(rows);
  effects.setMuzzles({ muzzle: () => false, heldPlace: (_player: string, out: THREE.Matrix4) => { out.makeTranslation(3, 0, 0); return true; } });
  await settle();
  step(1000);
  assert.equal(effects.player.active, 0);
  rows[1] = torch(1030);
  step(1100, { changed: [rows[1]] });
  await settle();
  step(1300);
  await settle();
  step(1500);
  assert.equal(effects.player.active, 1);
  assert.ok(effects.player.draw.data[0] > 2);
  rows[1] = torch(1024);
  step(1600, { changed: [rows[1]] });
  step(5000);
  assert.equal(effects.player.active, 0);
});

test('a helicopter smokes when it is damaged', async () => {
  const copter = (health: number, flags = 0): EntityState => entity('50:0', 7, { combat: { state: null, health, maxHealth: null, maxHealthOverride: null }, flags: { entity: flags, player: null } });
  const rows = [copter(750)], { effects, step } = stage(rows);
  await settle();
  step(1000);
  assert.equal(effects.player.active, 0);
  rows[0] = copter(300);
  step(1100, { changed: [rows[0]] });
  assert.equal(effects.player.active, 1);
  // The smoke stays for a moment while the flames begin.
  rows[0] = copter(100, 2);
  step(1500, { changed: [rows[0]] });
  assert.equal(effects.player.active, 3);
  step(6000);
  assert.equal(effects.player.active, 2);
});

const SHOOTER = [entity('10:0', 1, { player: { steamId: '7', name: 'a' } }), entity('20:0', 2, { parent: { networkId: '10', entity: '10:0', bone: 1 } })];
const shot = (change: Partial<SignalEvent> = {}): SignalEvent => ({ kind: 'signal.event', text: null, tMs: 1000, seq: 2, entity: '20:0', signal: 0, player: '10:0', ...change });

test('a shot has its flash at the muzzle, and only one', async () => {
  const { effects, step } = stage(SHOOTER), asked: string[] = [];
  effects.setMuzzles({ heldPlace: () => false, muzzle: (player: string, out: THREE.Matrix4) => { asked.push(player); out.makeTranslation(3, 0, 0); return true; } });
  step(1000, { signals: [shot()], effects: [event({})] });
  await settle();
  step(1050);
  await settle();
  step(1100);
  assert.equal(effects.player.active, 1);
  assert.ok(asked.includes('10:0'));
  assert.ok(effects.player.drawn > 0);
  assert.ok(effects.player.draw.data[0] > 1);
  // Another shot that the demo has only as an effect.
  step(1300, { effects: [event({ tMs: 1300, seq: 3 })] });
  assert.equal(effects.player.active, 2);
});

test('the flash of a shooter that the page does not know is still there', async () => {
  const { effects, step } = stage([]);
  step(1000, { effects: [event({ position: [2, 1, 0], normal: null, sourceSteamId: '99' })] });
  await settle();
  step(1050);
  await settle();
  step(1060);
  assert.ok(effects.player.drawn > 0);
});

test('a flash in front of the eyes goes to the muzzle when the figure is there', async () => {
  const { effects, step } = stage(SHOOTER), { camera, view } = eye(10);
  let there = false;
  effects.setMuzzles({ heldPlace: () => false, muzzle: (_player: string, out: THREE.Matrix4) => { out.makeTranslation(3, 0, 0); return there; } });
  step(1000, { signals: [shot()] });
  await settle();
  step(1050);
  await settle();
  step(1060);
  const middle = (): number => { const { draw } = effects.player; let sum = 0; for (let i = 0; i < draw.count; i++) sum += draw.data[i * NUMBERS]; return sum / draw.count; };
  assert.ok(Math.abs(middle()) < 1, String(middle()));
  // The replay is paused and the camera stands still.
  assert.equal(effects.update(camera, view, false), false);
  there = true;
  assert.equal(effects.update(camera, view, false), true);
  assert.ok(Math.abs(middle() - 3) < 1, String(middle()));
  assert.equal(effects.update(camera, view, false), false);
});

test('a silencer changes the flash, and other signals have none', async () => {
  const rows = [...SHOOTER, entity('30:0', 3)], { files, effects, step } = stage(rows, { '20:0': ['30:0'] });
  step(1000, { signals: [shot(), shot({ seq: 3, signal: 3 })] });
  await settle();
  step(1050);
  await settle();
  step(1060);
  assert.equal(effects.player.active, 1);
  assert.ok(files.asked.some(path => path.endsWith('attack_silenced.prefab')));
  assert.ok(!files.asked.some(path => path.endsWith('attack.prefab')));
});

test('a system rests where the game hides it', async () => {
  const files = source({ a: file([system({ loop: true, rate: 20, distance: 40 }), system({ loop: true, rate: 20 })]) }), player = new EffectPlayer(files, () => {}, () => {});
  player.catchUpMs = Infinity;
  player.play('a', { tMs: 0, seed: 3, at: { position: [0, 0, 0], normal: null } });
  const [near, far] = [eye(20), eye(60)], drawn = (tMs: number, { camera, view }: typeof near): number => { player.update(tMs, camera, view, true); return player.drawn; };
  drawn(100, near);
  await settle();
  const both = drawn(3000, near), one = drawn(3100, far);
  assert.ok(one > 0 && one < both, `${one} of ${both}`);
  assert.ok(drawn(9000, near) > one, 'it goes on when the camera comes back');
});

test('the pieces of a broken wall fall and leave dust', async () => {
  const { effects, step } = stage([]), wall = event({ type: BROKEN, prefabId: 5, prefab: null, number: 2, normal: null });
  step(1000, { effects: [wall] });
  assert.equal(effects.player.active, 8);
  await settle();
  step(1100);
  assert.equal(effects.player.drawn, 0);
  step(1500);
  assert.ok(effects.player.drawn >= 4, String(effects.player.drawn));
});

const CUBE = new THREE.BoxGeometry(2, 1, 0.5), numbers = (name: string): number[] => Array.from(CUBE.getAttribute(name).array);
const PIECES = {
  solids: [{ positions: numbers('position'), normals: numbers('normal'), uvs: numbers('uv'), corners: Array.from(CUBE.index!.array) }],
  bodies: [[1, 2, 3], [0, 1, 0]].map(position => ({ path: '', look: 0, mesh: 0, position: position as [number, number, number], axes: [1, 0, 0, 0, 1, 0, 0, 0, 1], scale: [1, 1, 1] as [number, number, number] })),
};

test('pieces keep their middle, their thin side, and a face to the outside', () => {
  const { attributes: { position, normal, middle, thin }, index } = pieceGeometry(parseEffectFile(JSON.stringify(file([], PIECES))), 0);
  assert.deepEqual([middle.count, index!.count], [48, 72]);
  assert.deepEqual([...middle.array.slice(0, 4)], [-1, 2, 3, 1]);
  assert.deepEqual([...thin.array.slice(0, 4)].map(value => value + 0), [0, 0, 1, 0.25]);
  const [a, b, c] = [0, 1, 2].map(i => new THREE.Vector3().fromBufferAttribute(position, index!.getX(i)));
  const face = b.sub(a).cross(c.sub(a)).normalize(), side = new THREE.Vector3().fromBufferAttribute(normal, index!.getX(0));
  assert.ok(face.dot(side) > 0.99);
});

test('a broken wall falls into its pieces for some seconds', async () => {
  const { effects, files, step } = stage([]), wall = event({ type: BROKEN, prefabId: 5, prefab: null, number: 2, normal: [0, 1, 0], ahead: [0, 0, 1] });
  const meshes = (): boolean[] => effects.debris.root.children.map(mesh => mesh.visible);
  step(1000, { effects: [wall] });
  assert.ok(files.asked.includes('effect/broken/5.2'));
  await settle();
  await settle();
  step(1500);
  assert.deepEqual(meshes(), [true]);
  assert.equal((effects.debris.root.children[0] as THREE.Mesh<THREE.InstancedBufferGeometry>).geometry.instanceCount, 1);
  step(12_000);
  assert.deepEqual([meshes(), effects.debris.active], [[false], 0]);
  effects.setAmount('large');
  step(13_000, { effects: [{ ...wall, seq: 99, tMs: 13_000 }] });
  assert.equal(effects.debris.active, 0, 'simple graphics leave them out');
});

test('an effect without a name gets it from its file', async () => {
  const { effects, files, step } = stage(SHOOTER);
  step(1000, { effects: [event({ prefab: null, prefabId: 77 })] });
  assert.equal(effects.player.active, 0);
  await settle();
  step(1050);
  await settle();
  step(1060);
  // The file has the path of a flash, so it needs the barrel and not the ground.
  assert.ok(files.asked.some(path => path.endsWith('attack.prefab')));
  assert.equal(effects.player.active, 1);
});

test('a rocket plays until it is gone, and nothing shows when effects are off', async () => {
  const { effects, step } = stage([]), rocket = entity('40:0', 4);
  effects.player.catchUpMs = Infinity;
  step(1000, { changed: [rocket] });
  await settle();
  step(1500);
  assert.ok(effects.player.drawn > 0);
  step(1600, { removed: ['40:0'] });
  step(4000);
  assert.equal(effects.player.active, 0);
  assert.equal(effects.setAmount('none'), false);
  step(4100, { changed: [rocket], effects: [event({ tMs: 4100, seq: 9 })] });
  assert.equal(effects.player.active, 0);
  assert.equal(effects.setAmount('large'), true);
  step(4200, { effects: [event({ tMs: 4200, seq: 10, prefab: 'assets/bundled/prefabs/fx/impacts/bullet/wood/wood1.prefab' })] });
  assert.equal(effects.player.active, 0);
  step(4300, { effects: [event({ tMs: 4300, seq: 11, prefab: 'assets/prefabs/weapons/rocketlauncher/effects/rocket_explosion.prefab' })] });
  assert.equal(effects.player.active, 1);
});

test('smoke gets a small picture when it covers much, and keeps it for a while', () => {
  assert.equal(shareFor(1, 40, 1, 1), 1);
  assert.equal(shareFor(2, 8, 0, 1), 1);
  assert.equal(shareFor(2, 8, 0, 2), 2);
  assert.equal(shareFor(2, 12, 0.8, 2), 2);
  assert.equal(shareFor(2, 12, 0.8, 4), 4);
  assert.equal(shareFor(2, 12, 0.9, 2), 4);
  assert.equal(shareFor(4, 12, 0, 1), 4);
  assert.equal(shareFor(2, 0, NaN, 2), 1);
});

test('large smoke and sharp things never share a draw', () => {
  const draw = new ParticleDraw(), at = new THREE.Vector3(), one = [1, 1, 1, 1];
  const add = (count: number, area: number): void => {
    const first = draw.count;
    for (let i = 0; i < count; i++) draw.add(at, at, at, one, one);
    draw.large(first, area, 0);
  };
  draw.begin();
  draw.use(0);
  add(2, 0);
  add(3, 100);
  add(1, 100);
  add(4, 0);
  draw.use(1);
  add(1, 300);
  add(2, 0);
  draw.end([]);
  assert.equal(draw.draws, 5);
  assert.equal(draw.smoke, 500);
  draw.dispose();
});

test('sharp draws get a place among the large smoke', () => {
  const places = (...areas: number[]): { count: number; out: number[] } => {
    const out: number[] = [];
    return { count: placesOf(areas.flatMap((area, i) => [i, 1, 0, area]), out), out };
  };
  // Behind all smoke, between, and in front of all of it.
  assert.deepEqual(places(0, 50, 0, 0, 50, 0), { count: 1, out: [BEHIND, 0, 0, 0, 1, IN_FRONT] });
  assert.deepEqual(places(0, 0), { count: 0, out: [IN_FRONT, IN_FRONT] });
  assert.deepEqual(places(50, 50), { count: 0, out: [0, 0] });
  // Of six groups, those with the least smoke between them share one of the four places.
  assert.deepEqual(places(9, 0, 1, 0, 9, 0, 8, 0, 2, 0, 7, 0, 9), { count: 4, out: [0, 0, 1, 0, 1, 1, 2, 2, 3, 2, 3, 3, 4] });
  assert.equal(places(9, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 9).count, 4);
});

test('fewer particles show at a lower level', async () => {
  const files = source({ 'a.prefab': file([system({ bursts: [{ time: 0, count: 200, cycles: 1, interval: 1, chance: 1 }] })]) });
  const count = async (level: 'low' | 'high'): Promise<number> => {
    const player = new EffectPlayer(files, () => undefined, () => {}), { camera, view } = eye(40);
    player.catchUpMs = Infinity;
    player.setParticles(level);
    player.play('a.prefab', { tMs: 0, seed: 1, at: { position: [0, 0, 0], normal: null } });
    player.update(300, camera, view, true);
    await settle();
    player.update(300, camera, view, true);
    return player.drawn;
  };
  const few = await count('low'), all = await count('high');
  assert.ok(few > 0 && few < all * 0.7, `${few} of ${all}`);
});

test('an effect that is too far wakes as soon as the camera is near', async () => {
  const files = source({ 'a.prefab': file([system({ loop: true, rate: 100, bursts: [] })]) });
  const player = new EffectPlayer(files, () => undefined, () => {}), away = eye(4000), near = eye(6);
  player.catchUpMs = Infinity;
  player.play('a.prefab', { tMs: 0, seed: 1, at: { position: [0, 0, 0], normal: null } });
  player.update(1000, away.camera, away.view, true);
  await settle();
  player.update(1000, away.camera, away.view, true);
  player.update(1010, away.camera, away.view, true);
  assert.equal(player.drawn, 0);
  player.update(1020, near.camera, near.view, true);
  assert.ok(player.drawn > 0);
});

test('a large effect keeps its particles for a moment at a lower level', async () => {
  const burst = (time: number): { time: number; count: number; cycles: number; interval: number; chance: number } => ({ time, count: 50, cycles: 1, interval: 1, chance: 1 });
  const files = source({ 'a.prefab': file([system({ bursts: [burst(0), burst(0.306)] })]) }), { camera, view } = eye(4);
  const counts = async (level: 'low' | 'high'): Promise<number[]> => {
    const player = new EffectPlayer(files, () => undefined, () => {});
    player.catchUpMs = Infinity;
    player.setParticles(level);
    player.play('a.prefab', { tMs: 0, seed: 1, at: { position: [0, 0, 0], normal: null } });
    player.update(300, camera, view, true);
    await settle();
    return [301, 310, 340].map(tMs => { player.update(tMs, camera, view, true); return player.drawn; });
  };
  assert.deepEqual(await counts('high'), [50, 100, 100]);
  assert.deepEqual(await counts('low'), [50, 50, 100]);
});
