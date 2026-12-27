import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { DEFAULT_DECOR_DISTANCE, DecorObjects } from '../../src/scene/decorObjects.ts';
import type { AssetCatalog, AssetLibrary } from '../../src/scene/assets.ts';
import { CullView } from '../../src/scene/cullView.ts';
import type { ShellModel } from '../../src/scene/localModels.ts';
import type { PrefabScene, SceneGroup } from '../../src/scene/world/sceneFile.ts';
import { Assets, model, tick } from './sceneFixtures.ts';
import type { DecorPlacement } from '../../src/replay/types.ts';

const CLIFF = 1657861052;
const CLIFF_MODEL = 'assets/bundled/prefabs/autospawn/decor/cliff_hills/cliff_hills_large_a.glb';

const catalog: AssetCatalog = {
  version: 1, revision: 'synthetic', prefabRevision: 'synthetic', source: { url: 'https://example.test', revision: 'synthetic' },
  gradeTokens: {}, skinTokens: {},
  prefabs: { [CLIFF]: { name: 'cliff_hills_large_a', path: 'assets/bundled/prefabs/autospawn/decor/cliff_hills/cliff_hills_large_a.prefab', category: 'excluded', kind: 'decor' } },
  models: { [CLIFF_MODEL]: model },
  bindings: { [`${CLIFF}:default`]: { model: CLIFF_MODEL, match: 'decor-prefab-path' } },
};

const placement = (prefabId: number, position: [number, number, number]): DecorPlacement =>
  ({ prefabId, position, rotation: [0, 0, 0], scale: [1, 1, 1] });

/** Moves the camera, runs the frames that loads need, and counts what draws. It looks
 * down on the target, so that everything there is in view. */
class Stage {
  readonly parent = new THREE.Group();
  readonly decor: DecorObjects;
  private readonly camera = new THREE.PerspectiveCamera(60, 1, 0.1, 10_000);
  private readonly view = new CullView();

  constructor(assets: ConstructorParameters<typeof DecorObjects>[2], of = catalog) { this.decor = new DecorObjects(this.parent, of, assets); }

  async look(from: [number, number, number], at: [number, number, number]): Promise<void> {
    this.camera.position.set(...from);
    this.camera.lookAt(...at);
    this.view.update(this.camera, 1440);
    for (let frame = 0; frame < 6; frame++) {
      this.decor.update(this.camera.position);
      this.decor.cull(this.view);
      await tick();
    }
    this.decor.cull(this.view);
  }

  /** Instances that draw. */
  get drawn(): number {
    return this.parent.children.reduce((sum, child) => sum + (child instanceof THREE.InstancedMesh && child.visible ? child.count : 0), 0);
  }
}

test('without the game decor renders inside the distance and hides outside it', async () => {
  const stage = new Stage(new Assets());
  stage.decor.setPlacements([placement(CLIFF, [100, 5, 0])]);
  // Native +X mirrors to renderer -X, so the anchor sits at (-100, 5, 0).
  await stage.look([-100, 5, 20], [-100, 5, 0]);
  assert.equal(stage.drawn, 1);
  await stage.look([-100, 5, 1900], [-100, 5, 0]);
  assert.equal(stage.drawn, 0);
  stage.decor.setMaxDistance(2000);
  await stage.look([-100, 5, 1900], [-100, 5, 0]);
  assert.equal(stage.drawn, 1);
  stage.decor.setMaxDistance(0);
  await stage.look([-100, 5, 20], [-100, 5, 0]);
  assert.equal(stage.drawn, 0);
  stage.decor.dispose();
  assert.equal(stage.parent.children.length, 0, 'dispose removes the meshes');
});

test('disposing releases the shared model', async () => {
  const assets = new Assets();
  const stage = new Stage(assets);
  stage.decor.setPlacements([placement(CLIFF, [0, 0, 0]), placement(CLIFF, [5, 0, 0])]);
  await stage.look([0, 0, 20], [0, 0, 0]);
  assert.equal(stage.drawn, 2);
  assert.deepEqual(assets.acquired, [CLIFF_MODEL], 'the model loads once');
  stage.decor.dispose();
  assert.equal(assets.usage.models, 0);
});

test('a failed decor load is reported', async () => {
  const failing = { acquire: async () => { throw new Error('model download failed'); } } as unknown as Pick<AssetLibrary, 'acquire'>;
  const stage = new Stage(failing);
  stage.decor.setPlacements([placement(CLIFF, [0, 0, 0])]);
  await stage.look([0, 0, 20], [0, 0, 0]);
  assert.equal(stage.decor.loadErrors.length, 1);
  assert.match(stage.decor.loadErrors[0], /model download failed/);
  stage.decor.dispose();
});

test('unbound and unlisted decor models never load', async () => {
  const assets = new Assets();
  const stage = new Stage(assets, {
    ...catalog,
    bindings: { ...catalog.bindings, '999:default': { model: 'models/evil.glb', match: 'decor-prefab-path' } },
  });
  stage.decor.setPlacements([placement(999, [0, 0, 0]), placement(424242, [0, 0, 0]), placement(CLIFF, [10, 0, 0])]);
  await stage.look([-10, 0, 20], [-10, 0, 0]);
  assert.deepEqual(assets.acquired, [CLIFF_MODEL]);
  assert.equal(stage.drawn, 1);
  stage.decor.dispose();
});

test('decor distance clamps to 0..2000 and ignores nonfinite values', async () => {
  const stage = new Stage(new Assets());
  assert.equal(DEFAULT_DECOR_DISTANCE, 800);
  stage.decor.setPlacements([placement(CLIFF, [0, 0, 0])]);
  stage.decor.setMaxDistance(5000);
  await stage.look([0, 0, 1900], [0, 0, 0]);
  assert.equal(stage.drawn, 1);
  await stage.look([0, 0, 2100], [0, 0, 0]);
  assert.equal(stage.drawn, 0);
  stage.decor.setMaxDistance(-5);
  await stage.look([0, 0, 20], [0, 0, 0]);
  assert.equal(stage.drawn, 0);
  stage.decor.setMaxDistance(NaN);
  await stage.look([0, 0, 20], [0, 0, 0]);
  assert.equal(stage.drawn, 0, 'a non-finite value leaves the distance unchanged');
  stage.decor.dispose();
});

const HUT = 7, MONUMENT = 8, NOTHING = 9;
const at = (x: number): number[] => [1, 0, 0, 0, 1, 0, 0, 0, 1, x, 0, 0];

function prefab(path: string, radius: number, groups: Omit<SceneGroup, 'center'>[], places: number[], shell: string | null = null): PrefabScene {
  return { path, center: [0, 0, 0], radius, shell, groups: groups.map(group => ({ center: [0, 0, 0], ...group })), places: new Float32Array(places) };
}

/** An installed game that knows a few prefabs. */
class Game extends Assets {
  shells: string[] = [];
  private readonly scenes = new Map([
    [HUT, prefab('hut', 2, [{ model: 'hut', radius: 2, first: 0, count: 1 }], at(0))],
    [MONUMENT, prefab('monument', 100, [
      { model: 'wall', radius: 2, first: 0, count: 2 },
      { model: 'bolt', radius: 0.05, first: 2, count: 1 },
    ], [...at(-50), ...at(50), ...at(0)], '~shell/8')],
  ]);

  async prefabScene(id: number): Promise<PrefabScene> {
    const scene = this.scenes.get(id);
    if (!scene) throw new Error('not in the game');
    return scene;
  }

  async shell(name: string, finest: number): Promise<ShellModel> {
    this.shells.push(`${name} ${finest}`);
    return { geometries: [new THREE.BoxGeometry(200, 20, 200)], levels: [{ error: 0.6, triangles: 12 }] };
  }
}

test('with the game an object ends by its size on the screen', async () => {
  const stage = new Stage(new Game());
  stage.decor.setPlacements([placement(HUT, [0, 0, 0]), placement(NOTHING, [3, 0, 0])]);
  // Two metres are three pixels at about 830 metres.
  await stage.look([0, 0, 600], [0, 0, 0]);
  assert.equal(stage.drawn, 1, 'a prefab that nobody knows shows nothing');
  await stage.look([0, 0, 1000], [0, 0, 0]);
  assert.equal(stage.drawn, 0);
  stage.decor.setMaxDistance(2000);
  await stage.look([0, 0, 1000], [0, 0, 0]);
  assert.equal(stage.drawn, 1);
  stage.decor.dispose();
});

/** Scales of everything that draws. */
const scales = (stage: Stage): number[] => stage.parent.children.flatMap(child => {
  if (!(child instanceof THREE.InstancedMesh) || !child.visible) return [];
  const matrix = new THREE.Matrix4();
  return Array.from({ length: child.count }, (_, index) => { child.getMatrixAt(index, matrix); return Math.round(matrix.getMaxScaleOnAxis() * 1000) / 1000; });
}).sort();

test('what the game spawns has its own size, and a stage its own model', async () => {
  const game = new Game();
  const ore = 20, scene: PrefabScene = {
    ...prefab('ore', 3, [{ model: 'whole', radius: 3, first: 0, count: 1 }], [2, 0, 0, 0, 2, 0, 0, 0, 2, 0, 0, 0]),
    root: [2, 2, 2], growth: { least: [0.5, 0.5, 0.5], most: [0.6, 0.6, 0.6] }, stages: [{ model: 'rest', center: [0, 0, 0], radius: 1 }],
  };
  game.prefabScene = async () => scene;
  const stage = new Stage(game);
  stage.decor.add('spawned', { ...placement(ore, [0, 0, 0]), spawned: { share: 0.5, stage: 0 } });
  // The scale of the map takes the place of the prefab's own.
  stage.decor.add('map', { ...placement(ore, [4, 0, 0]), scale: [3, 3, 3] });
  await stage.look([0, 0, 20], [0, 0, 0]);
  assert.deepEqual(scales(stage), [1.1, 3]);
  assert.ok(!game.acquired.some(model => model.includes('rest')));
  stage.decor.remove('spawned');
  stage.decor.add('spawned', { ...placement(ore, [0, 0, 0]), spawned: { share: 0.5, stage: 1 } });
  await stage.look([0, 0, 20], [0, 0, 0]);
  assert.ok(game.acquired.some(model => model.includes('rest')));
  stage.decor.dispose();
});

test('of the looks for the biomes only the right one stands, and not far away', async () => {
  const game = new Game();
  const tuft = (biome: number): Omit<SceneGroup, 'center'> => ({ model: ['dry', 'green', 'red', 'frozen'][biome], radius: 1, first: biome, count: 1, biome, end: 40 });
  game.prefabScene = async () => prefab('track', 2, [0, 1, 2, 3].map(tuft), [0, 1, 2, 3].flatMap(() => at(0)));
  const stage = new Stage(game);
  stage.decor.setPlacements([placement(HUT, [0, 0, 0])]);
  await stage.look([0, 0, 20], [0, 0, 0]);
  assert.equal(stage.drawn, 1);
  assert.deepEqual(game.acquired.map(model => model.split(':').at(-1)), ['green']);
  stage.decor.setBiomes(x => x < 0 ? 0 : 3);
  await stage.look([0, 0, 20], [0, 0, 0]);
  assert.equal(stage.drawn, 1);
  assert.deepEqual(game.acquired.map(model => model.split(':').at(-1)), ['green', 'frozen']);
  await stage.look([0, 0, 60], [0, 0, 0]);
  assert.equal(stage.drawn, 0);
  stage.decor.dispose();
});

test('a monument is a shell from afar and real models nearby', async () => {
  const game = new Game();
  const stage = new Stage(game);
  stage.decor.setPlacements([placement(MONUMENT, [0, 0, 0])]);
  await stage.look([0, 0, 1500], [0, 0, 0]);
  assert.deepEqual(game.shells, ['~shell/8 1']);
  assert.deepEqual(game.acquired, []);
  await stage.look([0, 0, 150], [0, 0, 0]);
  assert.deepEqual(game.shells, ['~shell/8 1', '~shell/8 0'], 'the fine shell follows');
  assert.deepEqual(game.acquired, ['game:wall'], 'the bolt is too small to load');
  assert.equal(stage.drawn, 2);
  await stage.look([0, 0, 3], [0, 0, 0]);
  assert.deepEqual(game.acquired, ['game:wall', 'game:bolt']);
  await stage.look([0, 0, 1500], [0, 0, 0]);
  assert.equal(stage.drawn, 0);
  assert.equal(game.usage.models, 0, 'the models are free again');
  stage.decor.dispose();
  assert.equal(stage.parent.children.length, 0);
});

test('looking only at what is due gives the same as looking at everything', async () => {
  const track = 30;
  const make = async (): Promise<DecorObjects> => {
    const game = new Game(), usual = game.prefabScene.bind(game);
    game.prefabScene = async id => id !== track ? usual(id) : prefab('track', 5, [
      { model: 'rail', radius: 4, first: 0, count: 1 }, { model: 'tuft', radius: 1, first: 1, count: 2, end: 40 },
    ], [...at(0), ...at(-4), ...at(4)]);
    const { decor } = new Stage(game);
    decor.setPlacements(Array.from({ length: 60 }, (_, i) => placement([HUT, track, MONUMENT][i % 3], [(i * 397) % 1900 - 950, 0, (i * 211) % 1700 - 850])));
    decor.update(new THREE.Vector3());
    await tick();
    return decor;
  };
  interface Inside { dirty: boolean; sites: Map<string, { members: { wanted: boolean; group: SceneGroup }[] }> }
  const wanted = (decor: DecorObjects): string[] => [...(decor as unknown as Inside).sites].flatMap(([key, { members }]) => members.filter(one => one.wanted).map(one => `${key} ${one.group.model}`)).sort();
  const [due, all] = [await make(), await make()];
  const camera = new THREE.Vector3(-900, 30, -600);
  let changes = 0, last = '';
  for (let step = 0; step < 1500; step++) {
    camera.x += Math.cos(step / 90) * 6;
    camera.z += Math.sin(step / 70) * 5;
    camera.y = 30 + Math.sin(step / 40) * 25;
    due.update(camera);
    (all as unknown as Inside).dirty = true;
    all.update(camera);
    const now = wanted(due);
    assert.deepEqual(now, wanted(all), `step ${step}`);
    if (now.join() !== last) changes++;
    last = now.join();
  }
  assert.ok(changes > 50, `only ${changes} changes`);
  due.dispose();
  all.dispose();
});

test('a tree that the map and the demo both have shows once, until both are gone', async () => {
  const stage = new Stage(new Game());
  stage.decor.setPlacements([placement(HUT, [0, 0, 0])]);
  stage.decor.add('entity 1', placement(HUT, [0.01, 0, 0]));
  await stage.look([0, 0, 20], [0, 0, 0]);
  assert.equal(stage.drawn, 1);
  stage.decor.setPlacements([]);
  await stage.look([0, 0, 20], [0, 0, 0]);
  assert.equal(stage.drawn, 1);
  stage.decor.remove('entity 1');
  await stage.look([0, 0, 20], [0, 0, 0]);
  assert.equal(stage.drawn, 0);
  stage.decor.dispose();
});
