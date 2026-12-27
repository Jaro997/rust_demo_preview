// View directions, and what covers them.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import * as THREE from 'three';
import { ReplaySound } from '../../src/audio/replaySound.ts';
import type { SoundWorld } from '../../src/audio/types.ts';
import type { AdvanceDelta, EntityState, Snapshot, Vec3 } from '../../src/replay/types.ts';
import { WorldObjects } from '../../src/scene/worldObjects.ts';
import { Assets, catalog, entity, player, snapshot, tick } from './sceneFixtures.ts';

test('the line of a player and the player view have one direction, also when the recorded look is old', async () => {
  const world = new WorldObjects(new THREE.Group(), catalog, new Assets());
  const person = entity('1:0', player, [5, 0, 0]);
  person.components.player = { steamId: '7', name: 'Alice' };
  person.components.transform!.rotation = [20, 90, 0];
  person.components.modelState = { waterLevel: null, lookDir: [0, 0, 1], flags: null, poseType: null, velocity: null, ladderType: null };
  const both = async (): Promise<THREE.Vector3> => {
    world.setSnapshot(snapshot([structuredClone(person)]));
    await tick();
    const direction = new THREE.Vector3(...world.playerView('1:0')!.direction!), line = new THREE.Vector3();
    assert.equal(world.lookOf('1:0', new THREE.Vector3(), line), true);
    assert.ok(direction.distanceTo(line) < 1e-5, `${direction.toArray()} against ${line.toArray()}`);
    return direction;
  };
  assert.ok((await both()).x < -0.9, 'the body tells it');
  person.components.transform!.rotation = null;
  assert.ok((await both()).z > 0.99, 'only the look vector is known');
  world.dispose();
});

const usual = globalThis.fetch;
beforeEach(() => { globalThis.fetch = (() => Promise.resolve(new Response(null, { status: 404 }))) as typeof fetch; });
afterEach(() => { globalThis.fetch = usual; });

const WALL = 1, DOOR = 2, ROCK = 3;
const NAMES: Record<number, string> = { [WALL]: 'wall', [DOOR]: 'door.hinged.metal', [ROCK]: 'rock_formation' };
const block = (key: string, prefabId: number, position: Vec3, flags = 0): EntityState => ({
  entity: key,
  components: {
    network: { prefabId, group: null }, flags: { entity: flags, player: null },
    transform: { position, rotation: [0, 0, 0], space: 'world', positionSource: 'base-entity', rotationSource: 'base-entity', segment: 0, discontinuity: false },
    ...(prefabId === WALL && { building: { grade: 2, modelId: '0', beingDemolished: false } }),
  },
}) as EntityState;

/** A replay on a PC without the game, so there is no sound. */
function silent(...rows: EntityState[]): { sounds: ReplaySound; world: { rows: Map<string, EntityState>; empty: boolean }; go: (more: Partial<AdvanceDelta>) => void } {
  const world = { rows: new Map(rows.map(row => [row.entity, row])), empty: false };
  const sounds = new ReplaySound({
    get empty() { return world.empty; }, row: (key: string) => world.rows.get(key), rows: () => [...world.rows.values()],
    prefabName: (id: number) => NAMES[id] ?? null, groundAt: () => 0,
  } as unknown as SoundWorld, () => ({ close: () => Promise.resolve() }) as unknown as AudioContext);
  sounds.setSnapshot({ tMs: 0, entities: rows, effects: [], signals: [] } as unknown as Snapshot);
  return { sounds, world, go: more => { sounds.applyDelta({ tMs: 1, changed: [], removed: [], effects: [], signals: [], ...more } as unknown as AdvanceDelta); } };
}

// The wall stands across the x axis at x = 0; the renderer turns x around.
const HERE: Vec3 = [4, 1.5, 0], THERE: Vec3 = [-4, 1.2, 0];

test('a wall covers a player also without the sounds of the game', () => {
  const { sounds, go } = silent(block('1:0', WALL, [0, 0, 0]), block('9:0', ROCK, [0, 0, 0]));
  assert.equal(sounds.covers(HERE, THERE), false, 'nothing is read yet');
  sounds.frame(0, true, 1);
  assert.equal(sounds.covers(HERE, THERE), true);
  assert.equal(sounds.covers([4, 1.5, 5], [-4, 1.2, 5]), false, 'beside the wall');
  assert.equal(sounds.covers(HERE, [1, 1.2, 0]), false, 'before the wall');
  go({ removed: ['1:0'] });
  assert.equal(sounds.covers(HERE, THERE), false, 'a broken wall covers nobody');
  go({ changed: [block('2:0', WALL, [0, 0, 0])] });
  assert.equal(sounds.covers(HERE, THERE), true);
  sounds.dispose();
});

test('a closed door covers a player, an open one does not', () => {
  const { sounds, go } = silent(block('1:0', DOOR, [0, 0, 0]));
  sounds.frame(0, true, 1);
  assert.equal(sounds.covers(HERE, THERE), true);
  go({ changed: [block('1:0', DOOR, [0, 0, 0], 8)] });
  assert.equal(sounds.covers(HERE, THERE), false);
  sounds.dispose();
});

test('walls also count while the sound is switched off, and they wait for the world', () => {
  const { sounds, world } = silent(block('1:0', WALL, [0, 0, 0]));
  sounds.configure({ sound: false, volume: 100, gameVolume: 100, voiceVolume: 100, ambientVolume: 60 });
  world.empty = true;
  sounds.frame(0, true, 1);
  assert.equal(sounds.covers(HERE, THERE), false);
  world.empty = false;
  sounds.frame(0, true, 1);
  assert.equal(sounds.covers(HERE, THERE), true);
  sounds.dispose();
});
