import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Buildings } from '../../src/audio/buildings.ts';
import { Agenda } from '../../src/audio/clock.ts';
import { EmoteSounds } from '../../src/audio/emoteSounds.ts';
import { EntitySounds } from '../../src/audio/entitySounds.ts';
import { Footsteps } from '../../src/audio/footsteps.ts';
import type { EffectUse, PrefabPlayer } from '../../src/audio/prefabPlayer.ts';
import type { GestureSounds, PrefabSounds, SoundDefinition, SoundWorld } from '../../src/audio/types.ts';
import { WeaponSounds } from '../../src/audio/weaponSounds.ts';
import type { Components, EntityState, SignalEvent, Vec3 } from '../../src/replay/types.ts';

const NOTHING: PrefabSounds = { definitions: {}, players: [], switches: [], steps: null, fields: {}, effects: {}, engines: [], actions: {}, door: {}, materials: [], silencer: false, brake: false };

/** A world of rows with places, and a player that writes down what it is asked for. */
class Stage {
  readonly table = new Map<string, EntityState>();
  readonly places = new Map<string, Vec3>();
  readonly heard: { name: string; use: EffectUse }[] = [];
  readonly loops: string[] = [];
  readonly prefabs = new Map<string, PrefabSounds>();
  height = 0;
  readonly world: SoundWorld;
  readonly player: PrefabPlayer;

  constructor() {
    const { table, places } = this;
    const heightOf = (): number => this.height;
    this.world = {
      view: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], eyesOf: null,
      get players() { return [...table.values()].filter(row => row.components.player).map(row => ({ entity: row.entity, position: places.get(row.entity) ?? null })); },
      row: key => table.get(key), rows: () => [...table.values()], place: key => places.get(key) ?? null, heading: () => 0,
      prefabName: () => null, groundAt: () => heightOf(), landmarks: [], landmark: () => [],
    };
    const pool = {
      distance: (place: Vec3) => Math.hypot(...place), listener: { place: [0, 0, 0], right: [1, 0, 0] },
      play: (definition: SoundDefinition) => { this.loops.push(definition.name); return { ended: false, gain: 1, rate: 1 }; },
      stop: () => { this.loops.push('stop'); },
    };
    this.player = {
      pool, files: { prefab: (name: string) => this.prefabs.get(name) ?? null, withPrefab: (name: string, take: (sounds: PrefabSounds) => void) => { const known = this.prefabs.get(name); if (known) take(known); } },
      prepare: () => {}, load: () => {}, time: (tMs: number) => tMs / 1000,
      effect: (name: string, use: EffectUse) => this.heard.push({ name, use }),
      loop: (_: PrefabSounds, field: string) => { this.loops.push(field); return { ended: false, gain: 1, rate: 1 }; },
      sound: ({ name }: SoundDefinition, use: EffectUse) => { this.heard.push({ name, use }); return { ended: false, gain: 1, rate: 1 }; },
      field: (sounds: PrefabSounds, field: string, use: EffectUse, index = 0) => sounds.fields[field]?.[index] !== undefined && this.heard.push({ name: sounds.fields[field][index], use }) > 0,
    } as unknown as PrefabPlayer;
  }

  put(entity: string, place: Vec3, components: Omit<Components, 'network'>, prefabId = 1): EntityState {
    const row: EntityState = { entity, components: { network: { prefabId, group: 0 }, ...components } };
    this.table.set(entity, row);
    this.places.set(entity, place);
    return row;
  }
}

const state = (flags: number, waterLevel = 0): Components['modelState'] => ({ waterLevel, lookDir: null, flags, poseType: null, velocity: null, ladderType: null });
const surfaces = Object.fromEntries(['footstep', 'jump-start', 'jump-land'].flatMap(kind => ['boots', 'barefoot'].flatMap(shoes => ['concrete', 'metal', 'water', 'generic'].map(material => [`${kind}/${shoes}/${material}`, [`${kind}/${shoes}/${material}`]]))));

function walk(stage: Stage, steps: Footsteps, speed: number, seconds: number, flags = 4, from = 0): void {
  for (let ms = 0; ms <= seconds * 1000; ms += 10) {
    stage.put('5:0', [0, 0, speed * ms / 1000], { player: { steamId: null, name: null }, modelState: state(flags) });
    steps.update(from + ms);
  }
}

test('a runner steps left and right in the pace of the movement', () => {
  const stage = new Stage(), steps = new Footsteps(stage.world, stage.player, new Buildings(), surfaces, {});
  walk(stage, steps, 5.5, 4);
  const late = stage.heard.slice(4);
  assert.ok(late.length > 8);
  assert.deepEqual([...new Set(late.map(({ name, use }) => `${name} ${use.force}`))], ['footstep/barefoot/concrete hard']);
  const gaps = late.slice(1).map(({ use }, i) => use.tMs - late[i].use.tMs);
  // The feet of `3p_sprint` come down at 0.1684 s and 0.4366 s of 0.533 s.
  for (const gap of gaps) assert.ok(Math.min(Math.abs(gap - 268.2), Math.abs(gap - 264.8)) < 3, String(gap));
});

test('a known run keeps the steps even while the places swing', () => {
  const stage = new Stage(), run: Vec3 = [0, 0, 5.5];
  const steps = new Footsteps({ ...stage.world, get players() { return stage.world.players; }, run: () => run }, stage.player, new Buildings(), surfaces, {});
  for (let ms = 0; ms <= 4000; ms += 10) {
    stage.put('5:0', [0, 0, 5.5 * (ms / 1000 + 0.05 * Math.sin(ms / 60))], { player: { steamId: null, name: null }, modelState: state(4) });
    steps.update(ms);
  }
  const late = stage.heard.slice(4);
  assert.ok(late.length > 8 && late.every(({ use }) => use.force === 'hard'));
  for (let i = 1; i < late.length; i++) assert.ok(Math.abs(late[i].use.tMs - late[i - 1].use.tMs - 266.5) < 3);
});

test('driven feet make their own steps, also after a jump in time', () => {
  const stage = new Stage(), steps = new Footsteps(stage.world, stage.player, new Buildings(), surfaces, {});
  steps.drive('5:0');
  walk(stage, steps, 5.5, 2);
  steps.clear();
  walk(stage, steps, 5.5, 2, 4, 60_000);
  assert.equal(stage.heard.length, 0);
  steps.step('5:0', 'left', 'sprint', 62_000);
  assert.equal(stage.heard.length, 1);
  steps.drive('5:0', false);
  walk(stage, steps, 5.5, 2, 4, 62_010);
  assert.ok(stage.heard.length > 4);
});

test('who crouches, stands, or sits makes no steps, and a slower one softer ones', () => {
  const stage = new Stage(), steps = new Footsteps(stage.world, stage.player, new Buildings(), surfaces, {});
  walk(stage, steps, 1.7, 2, 5);
  walk(stage, steps, 0, 2, 4, 5000);
  walk(stage, steps, 5, 2, 516, 10_000);
  assert.equal(stage.heard.length, 0);
  walk(stage, steps, 2.7, 2, 4, 15_000);
  assert.ok(stage.heard.length >= 4);
  assert.ok(stage.heard.every(({ use }) => use.force === 'medium'));
});

test('shoes, floor, water, a jump, and a landing choose the effect', () => {
  const stage = new Stage(), buildings = new Buildings();
  const steps = new Footsteps(stage.world, stage.player, buildings, surfaces, { 'shoes.boots': 'boots' });
  buildings.see({ entity: 'f:0', components: { network: { prefabId: 2, group: 0 }, building: { modelId: null, grade: 3, beingDemolished: null }, transform: { position: [0, 0, 0], rotation: [0, 0, 0] } as Components['transform'] } }, 'foundation');
  const wear = { uid: '1', slots: 7, items: [{ shortname: 'shoes.boots' }] } as unknown as NonNullable<Components['inventory']>['wear'];
  const row = (flags: number, water = 0): void => { stage.put('5:0', [0, 0, 0], { player: { steamId: null, name: null }, inventory: { main: null, belt: null, wear }, modelState: state(flags, water) }); };
  row(4);
  steps.update(0);
  steps.step('5:0', 'left', 'sprint', 1);
  row(2);
  for (let ms = 10; ms < 500; ms += 10) steps.update(ms);
  row(4);
  steps.update(500);
  row(4, 0.2);
  steps.update(510);
  steps.step('5:0', 'left', 'jog', 511);
  steps.step('nobody', 'left', 'jog', 511);
  assert.deepEqual(stage.heard.map(({ name }) => name), ['footstep/boots/metal', 'jump-start/boots/metal', 'jump-land/boots/metal', 'footstep/boots/water']);
});

function definition(name: string, loop = false): SoundDefinition {
  return { name, clips: [], far: [], sources: [{ min: 1, max: 40, volume: 1, rolloff: null, blend: null, spread: null }, null], class: null, loop, randomStart: false, volume: 1, volumeVariation: 0, pitch: 1, pitchVariation: 0, voices: { unlimited: true, total: 1, near: 1, range: 1, fadeOut: 0, gap: 0 } };
}

test('the flag of a furnace starts and ends its loop and plays the change once', () => {
  const stage = new Stage(), agenda = new Agenda(), sounds = new EntitySounds(stage.world, stage.player, agenda);
  const part = { active: true, immediate: true, delay: [0, 0], offset: [0, 0, 0] } as const;
  const furnace: PrefabSounds = {
    ...NOTHING, definitions: { loop: definition('burns', true), on: definition('lights'), off: definition('goes out') },
    players: [{ definition: 'loop', ...part }, { definition: 'on', ...part }, { definition: 'off', ...part }],
    switches: [{ flag: 2, not: 0, on: [{ player: 0, run: 'show' }, { player: 1, run: 'show' }, { player: 2, run: 'hide' }], off: [{ player: 0, run: 'hide' }, { player: 1, run: 'hide' }, { player: 2, run: 'show' }] }],
  };
  const flags = (entity: number): EntityState => stage.put('9:0', [3, 0, 0], { flags: { entity, player: null } });
  sounds.see(flags(0), furnace, 0);
  sounds.update(0, 0);
  assert.deepEqual([stage.loops, stage.heard.length], [[], 0], 'silent when it appears');
  sounds.see(flags(2), furnace, 100);
  sounds.update(100, 0.1);
  assert.deepEqual([stage.loops, stage.heard.map(({ name }) => name)], [['burns'], ['lights']]);
  sounds.see(flags(0), furnace, 200);
  sounds.update(200, 0.2);
  assert.deepEqual([stage.loops, stage.heard.map(({ name }) => name)], [['burns', 'stop'], ['lights', 'goes out']]);
});

test('a horn sounds while its flag is on, also the one of the tugboat with its own flag', () => {
  const loop = (name: string): SoundDefinition => ({ name, loop: true, pitch: 1, sources: [{ min: 1, max: 100, volume: 1, rolloff: null, blend: null, spread: null }, null] } as unknown as SoundDefinition);
  const once = (name: string): SoundDefinition => ({ name, loop: false } as unknown as SoundDefinition);
  const definitions = { start: once('start'), loop: loop('loop'), end: once('end') };
  for (const [flag, fields, heard] of [
    [65536, { hornStart: ['start'], hornLoop: ['loop'] }, ['start']],
    [1 << 30, { hornStart: ['start'], hornLoop: ['loop'], hornStop: ['end'] }, ['start', 'end']],
  ] as const) {
    const stage = new Stage(), entities = new EntitySounds(stage.world, stage.player, new Agenda());
    const sounds: PrefabSounds = { ...NOTHING, definitions, fields };
    const show = (flags: number, tMs: number): void => {
      entities.see(stage.put('5:0', [1, 0, 0], { flags: { entity: flags, player: null } } as unknown as Components), sounds, tMs);
      entities.update(tMs, tMs / 1000);
    };
    show(0, 0);
    assert.deepEqual(stage.loops, []);
    show(flag, 100);
    assert.deepEqual(stage.loops, ['loop']);
    show(0, 200);
    assert.deepEqual(stage.loops, ['loop', 'stop']);
    assert.deepEqual(stage.heard.map(({ name }) => name), heard);
  }
});

test('who falls into the water splashes once and is heard while moving in it', () => {
  const stage = new Stage(), steps = new Footsteps(stage.world, stage.player, new Buildings(), surfaces, {});
  stage.prefabs.set('assets/prefabs/player/player_model.prefab', { ...NOTHING, fields: { enterWaterSmall: ['small'], enterWaterLarge: ['large'], waterMovementDef: ['move'] } });
  for (let ms = 0; ms <= 1500; ms += 10) {
    const y = Math.max(0, 10 - ms * 0.01), water = ms < 1000 ? ms < 100 ? 0.5 : 0 : 0.5;
    stage.put('5:0', [0, y, 0], { player: { steamId: null, name: null }, modelState: state(0, water) });
    steps.update(ms);
  }
  assert.deepEqual(stage.heard.map(({ name }) => name).filter(name => !name.startsWith('footstep')), ['large']);
  assert.equal(stage.loops.at(-1), 'stop', 'a body that rests is silent');
});

test('a door sounds when it starts and when it arrives, unless it turns around', () => {
  const stage = new Stage(), agenda = new Agenda(), sounds = new EntitySounds(stage.world, stage.player, agenda);
  const door: PrefabSounds = { ...NOTHING, effects: { openStart: ['starts'], openEnd: ['is open'], closeStart: ['closes'], closeEnd: ['is shut'] }, door: { openStart: 0.1, openEnd: 1.1, closeStart: 0, closeEnd: 0.5 } };
  const flags = (entity: number, tMs: number): void => sounds.see(stage.put('9:0', [3, 0, 0], { flags: { entity, player: null } }), door, tMs);
  flags(0, 0);
  flags(8, 1000);
  agenda.run(1500);
  flags(0, 1600);
  agenda.run(9000);
  assert.deepEqual(stage.heard.map(({ name, use }) => [name, use.tMs]), [['starts', 1100], ['closes', 1600], ['is shut', 2100]]);
});

const signal = (entity: string, number: number, text: string | null = null): SignalEvent => ({ kind: 'signal.event', tMs: 1000, seq: 1, entity, signal: number, text, player: entity === 'gun:0' ? '5:0' : null });

const once = (name: string): SoundDefinition => ({ name, loop: false }) as unknown as SoundDefinition;

function armed(): { stage: Stage; agenda: Agenda; weapons: WeaponSounds; holds: (itemUid: string) => EntityState } {
  const stage = new Stage(), agenda = new Agenda(), weapons = new WeaponSounds(stage.world, stage.player, agenda, new Buildings());
  stage.prefabs.set('#7', {
    ...NOTHING, definitions: { open: once('open'), close: once('close'), draw: once('draw') }, effects: { attackFX: ['bang'], silencedAttack: ['puff'] }, fields: { reloadSounds: ['open', 'close'], thirdPersonDeploySound: ['draw'] },
    actions: { reload: { duration: 2, moments: [{ time: 0.5, name: 'ThirdPersonReloadSound', number: 0 }, { time: 1.5, name: 'ThirdPersonReloadSound', number: 1 }] } },
  });
  const holds = (itemUid: string): EntityState => stage.put('5:0', [0, 0, 0], { player: { steamId: null, name: null }, heldItem: { itemUid } });
  holds('77');
  weapons.see(stage.put('gun:0', [0, 1, 0], { heldEntity: { itemUid: '77' } }, 7));
  return { stage, agenda, weapons, holds };
}

test('a weapon shoots with its silencer, reloads step by step, and stops when it is put away', () => {
  const { stage, agenda, weapons, holds } = armed();
  weapons.signal(signal('gun:0', 0));
  const silencer = stage.put('mod:0', [0, 1, 0], { parent: { networkId: '1', entity: 'gun:0', bone: null } });
  weapons.seePart(silencer, { ...NOTHING, silencer: true });
  weapons.signal(signal('gun:0', 0));
  weapons.signal(signal('5:0', 4));
  weapons.signal(signal('gun:0', 3));
  agenda.run(1600);
  holds('78');
  agenda.run(9000);
  assert.deepEqual(stage.heard.map(({ name }) => name), ['bang', 'puff', 'draw', 'open']);
});

test('a loop that waits for the code of the game is silent, unless a flag or the distance starts it', () => {
  const part = { definition: 'loop', active: true, immediate: false, delay: [0, 0], offset: [0, 0, 0] } as const;
  const prefab = (name: string, more: Partial<PrefabSounds> = {}): PrefabSounds => ({ ...NOTHING, definitions: { loop: definition(name, true) }, players: [part], ...more });
  const heard = (sounds: PrefabSounds, entity = 0): string[] => {
    const stage = new Stage(), entities = new EntitySounds(stage.world, stage.player, new Agenda());
    entities.see(stage.put('9:0', [3, 0, 0], { flags: { entity, player: null } }), sounds, 0);
    entities.update(0, 0);
    return stage.loops;
  };
  assert.deepEqual(heard(prefab('minigun-gunshot-body-loop')), []);
  assert.deepEqual(heard(prefab('chainsaw-active')), []);
  assert.deepEqual(heard(prefab('smoke_loop')), ['smoke_loop']);
  assert.deepEqual([heard(prefab('quarry-engine-loop')), heard(prefab('quarry-engine-loop'), 2)], [[], ['quarry-engine-loop']]);
  assert.deepEqual(heard(prefab('buzz', { players: [{ ...part, within: 25 }] })), ['buzz']);
  const switched = prefab('burns', { switches: [{ flag: 2, not: 0, on: [{ player: 0, run: 'fadeIn' }], off: [{ player: 0, run: 'fadeOut' }] }] });
  assert.deepEqual([heard(switched), heard(switched, 2)], [[], ['burns']]);
});

test('the shots of a minigun are one loop that ends after the last one', () => {
  const { stage, agenda, weapons } = armed();
  stage.prefabs.set('#7', { ...NOTHING, definitions: { start: definition('start'), loop: definition('fire', true), stop: definition('tail') }, fields: { startDef: ['start'], loopDef: ['loop'], stopDef: ['stop'] } });
  for (let tMs = 1000; tMs <= 1500; tMs += 100) {
    agenda.run(tMs);
    weapons.signal({ ...signal('gun:0', 0), tMs });
  }
  agenda.run(1700);
  assert.deepEqual(stage.loops, ['start', 'fire']);
  agenda.run(3000);
  assert.deepEqual(stage.loops, ['start', 'fire', 'stop', 'tail']);
  weapons.signal({ ...signal('gun:0', 0), tMs: 4000 });
  weapons.remove('gun:0');
  agenda.run(9000);
  assert.deepEqual(stage.loops.slice(4), ['start', 'fire', 'stop']);
});

test('the sounds of a reload stop when it is broken off, and ring out when it was complete', () => {
  // The second step comes at 2500.
  for (const [next, atMs, heard, stopped] of [[0, 1800, ['open', 'bang'], 1], [0, 2600, ['open', 'close', 'bang'], 0], [3, 1800, ['open', 'open', 'close'], 0]] as const) {
    const { stage, agenda, weapons } = armed();
    weapons.signal(signal('gun:0', 3));
    agenda.run(atMs);
    weapons.signal({ ...signal('gun:0', next), tMs: atMs });
    agenda.run(9000);
    assert.deepEqual(stage.heard.map(({ name }) => name), heard);
    assert.equal(stage.loops.length, stopped);
  }
  const { stage, agenda, weapons, holds } = armed();
  weapons.signal(signal('gun:0', 3));
  agenda.run(1600);
  weapons.watch(holds('77'), 1700);
  agenda.run(1700);
  assert.equal(stage.loops.length, 0);
  weapons.watch(holds('78'), 1800);
  agenda.run(1750);
  assert.equal(stage.loops.length, 0, 'the picture does not show it yet');
  agenda.run(9000);
  assert.deepEqual(stage.loops, ['stop']);
  assert.deepEqual(stage.heard.map(({ name }) => name), ['open']);
});

test('a new thing sounds with the next picture, and a loop that gave way comes back after a while', () => {
  const stage = new Stage(), entities = new EntitySounds(stage.world, stage.player, new Agenda());
  const loop = { name: 'flight', loop: true, pitch: 1, sources: [{ min: 1, max: 100, volume: 1, rolloff: null, blend: null, spread: null }, null] } as unknown as SoundDefinition;
  const sounds: PrefabSounds = { ...NOTHING, definitions: { flight: loop }, players: [{ definition: 'flight', offset: [0, 0, 0], active: true, immediate: true, delay: [0, 0] }] };
  const voices: { ended: boolean; at: number }[] = [];
  Object.assign(stage.player.pool, { play: (_: unknown, { at }: { at: number }) => { const voice = { ended: false, gain: 1, rate: 1, at }; voices.push(voice); return voice; } });
  // Many other things, so that its turn in the usual round comes late.
  for (let i = 0; i < 50; i++) entities.see(stage.put(`${i}:0`, [900, 0, 0], {}), sounds, 0);
  for (let i = 0; i < 3; i++) entities.react(0, 0);
  entities.see(stage.put('rocket:0', [5, 0, 0], {}), sounds, 1040);
  entities.react(1000, 1);
  assert.deepEqual(voices.map(({ at }) => at), [1.04]);
  voices[0].ended = true;
  for (const at of [1.1, 1.5, 2.4]) entities.update(at * 1000, at);
  assert.equal(voices.length, 1);
  entities.update(2700, 2.7);
  assert.equal(voices.length, 2);
  entities.remove('rocket:0');
  assert.deepEqual(stage.loops, ['stop']);
});

test('a thing that falls is as loud as its hit, and a bullet is heard where it passes', () => {
  const stage = new Stage(), weapons = new WeaponSounds(stage.world, stage.player, new Agenda(), new Buildings());
  stage.prefabs.set('#3', { ...NOTHING, fields: { physImpactSoundDef: ['thud'], flybySound: ['whizz'], closeFlybySound: ['crack'] } });
  stage.put('box:0', [1, 0, 0], {}, 3);
  weapons.signal(signal('box:0', 13, '0.25'));
  weapons.signal(signal('box:0', 13, 'x'));
  const bullet = (x: number) => ({ tMs: 0, seq: 1, prefabId: 3, prefab: null, type: 1, position: [x, 0, -100] as Vec3, normal: [0, 0, 1] as Vec3, scale: 500, number: null, entity: null, local: null, bone: null, source: null, sourceSteamId: null });
  for (const x of [1, 5, 30]) weapons.bullet(bullet(x));
  weapons.bullet({ ...bullet(1), normal: [0, 0, 500], scale: null });
  assert.deepEqual(stage.heard.map(({ name, use }) => [name, use.gain ?? 1, use.tMs, use.place[2]]), [['thud', 0.25, 1000, 0], ['crack', 1, 200, 0], ['whizz', 1, 200, 0], ['crack', 1, 200, 0]]);
});

test('an emote sounds at the moments of its movement, also after a seek, and stops when it is cancelled', () => {
  const stage = new Stage();
  const sound = (name: string): SoundDefinition => ({ name, clips: [], loop: false }) as unknown as SoundDefinition;
  const sounds: GestureSounds = {
    definitions: { a: sound('first'), b: sound('second') },
    gestures: { 7: { end: 2, calls: [{ time: 0.5, sound: 'a' }, { time: 1.5, sound: 'b' }, { time: 2.5, sound: 'a' }] }, 8: { end: null, calls: [{ time: 0, sound: 'a' }] } },
  };
  const played: { name: string; tMs: number }[] = [];
  const player = { ...stage.player, sound: ({ name }: SoundDefinition, { tMs }: EffectUse) => { played.push({ name, tMs }); return { ended: false, gain: 1, rate: 1 }; } } as unknown as PrefabPlayer;
  const emotes = new EmoteSounds(stage.world, player, sounds);
  stage.put('5:0', [0, 0, 1], { player: { steamId: null, name: null } });
  const wave = { id: 7, startMs: 10_000 };
  emotes.see('5:0', wave);
  emotes.update(10_400);
  assert.deepEqual(played, []);
  emotes.update(10_600);
  emotes.see('5:0', { ...wave });
  emotes.update(13_000);
  // The movement of a gesture can be longer than the gesture.
  assert.deepEqual(played.splice(0), [{ name: 'first', tMs: 10_500 }, { name: 'second', tMs: 11_500 }]);
  emotes.see('5:0', null);
  assert.deepEqual(stage.loops.splice(0), ['stop', 'stop']);
  // The pool leaves out what is over already.
  emotes.clear();
  emotes.see('5:0', wave);
  emotes.update(11_600);
  assert.equal(played.splice(0).length, 2);
  emotes.see('5:0', { id: 8, startMs: 11_700 });
  assert.equal(stage.loops.splice(0).length, 2);
  emotes.update(11_800);
  assert.deepEqual(played.splice(0), [{ name: 'first', tMs: 11_700 }]);
  // Long after the start of a loop nothing is left of its first sound.
  emotes.clear();
  emotes.see('5:0', { id: 8, startMs: 11_700 });
  emotes.update(60_000);
  assert.deepEqual(played, []);
});
