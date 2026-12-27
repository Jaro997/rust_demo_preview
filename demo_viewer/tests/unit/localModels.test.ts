import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { AssetLibrary } from '../../src/scene/assets.ts';
import type { AssetCatalog, ModelAsset } from '../../src/scene/assets.ts';
import { checkLocalCatalog, mergeCatalogs, type LocalCatalog } from '../../src/scene/localCatalog.ts';
import { BLOCKS, parseLocalModel, parseLocalTexture, type Look, type LookLayer, type TextureUse } from '../../src/scene/localFiles.ts';
import { localMaterial } from '../../src/scene/localMaterial.ts';
import { samePicture } from '../../src/scene/localModels.ts';
import { LOAD_PRIORITY } from '../../src/scene/loadQueue.ts';
import { modelParts } from '../../src/scene/modelParts.ts';

const COLOR: TextureUse = { id: `${'a'.repeat(32)}s`, channels: 'rgba', format: BLOCKS.BC7 };
const NORMAL: TextureUse = { id: `${'b'.repeat(32)}l`, channels: 'rg11', format: BLOCKS.BC5 };
const LOOK: Look = {
  name: 'wood', mode: 'opaque', cutoff: 0.5, doubleSided: false, decal: false, color: [0.5, 0.25, 1, 1], uv: [2, 1, 0, 0.5],
  map: COLOR, normalMap: NORMAL, normalScale: 1, occlusionMap: null, occlusionStrength: 1, surfaceMap: null,
  specularWorkflow: false, smoothness: 0.5, metalness: 0, specular: [0, 0, 0], emission: [0, 0, 0], emissionMap: null,
  vertexColors: false, layers: [],
};
const LAYER: LookLayer = { map: COLOR, uv: [1, 1, 0, 0], mapSecond: false, color: [1, 1, 1, 1], mask: null, maskUv: [1, 1, 0, 0], maskSecond: true, invert: false, vertex: 2, factor: 1, falloff: 1 };

/** A model file of one square with a second level of one triangle. */
function modelFile(look: Look = LOOK, change: (record: Record<string, unknown>, part: Record<string, unknown>) => void = () => {}): Uint8Array<ArrayBuffer> {
  const position = new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]);
  const normal = new Int16Array(16).fill(32767);
  const uv = new Float32Array(8);
  const index = new Uint16Array([0, 1, 2, 0, 2, 3, 0, 1, 2, 0]);
  const blocks = [position, normal, uv, index];
  const offsets = blocks.map((_, at) => blocks.slice(0, at).reduce((sum, block) => sum + block.byteLength, 0));
  const part = { material: 0, vertices: 4, position: offsets[0], normal: offsets[1], uv: offsets[2], uv1: null, color: null, paint: null, index: offsets[3], wide: false, levels: [[0, 6], [6, 3]] };
  const record = { min: [0, 0, 0], max: [1, 1, 0], levels: [{ error: 0, triangles: 2 }, { error: 0.25, triangles: 1 }], materials: [look], parts: [part] };
  change(record, part);
  let text = JSON.stringify(record);
  text = text.padEnd(Math.ceil(text.length / 4) * 4);
  const file = new Uint8Array(16 + text.length + blocks.reduce((sum, block) => sum + block.byteLength, 0));
  file.set(new TextEncoder().encode('RDPM'));
  new DataView(file.buffer).setUint32(4, 1, true);
  new DataView(file.buffer).setUint32(8, text.length, true);
  file.set(new TextEncoder().encode(text), 16);
  blocks.forEach((block, at) => file.set(new Uint8Array(block.buffer), 16 + text.length + offsets[at]));
  return file;
}

function textureFile(format: number = BLOCKS.BC7): Uint8Array<ArrayBuffer> {
  const head = new Uint32Array(8 + 4 * 2);
  head.set([0x54504452, 1, format, 1, 2]);
  head.set([8, 8, 64, 64, 4, 4, 128, 16], 8);
  const file = new Uint8Array(144);
  file.set(new Uint8Array(head.buffer));
  return file;
}

test('a model file gives views into itself and its levels', () => {
  const file = modelFile();
  const model = parseLocalModel(file.buffer);
  assert.deepEqual(model.levels.map(level => level.error), [0, 0.25]);
  const [part] = model.parts;
  assert.equal(part.position.buffer, file.buffer);
  assert.deepEqual([...part.position.subarray(3, 6)], [1, 0, 0]);
  assert.deepEqual([...part.index], [0, 1, 2, 0, 2, 3, 0, 1, 2]);
  assert.equal(part.uv1, undefined);
  assert.equal(part.paint, undefined);
});

test('damaged model files are refused', () => {
  const good = modelFile();
  assert.throws(() => parseLocalModel(new ArrayBuffer(8)), /invalid local model/);
  for (const at of [0, 4, 9]) {
    const file = good.slice();
    file[at] ^= 0x7f;
    assert.throws(() => parseLocalModel(file.buffer), `byte ${at}`);
  }
  assert.throws(() => parseLocalModel(good.slice(0, good.length - 8).buffer), 'cut off');
  const broken: Parameters<typeof modelFile>[1][] = [
    (_, part) => { part.material = 3; },
    (_, part) => { part.levels = [[0, 6]]; },
    (_, part) => { part.vertices = 4000; },
    (_, part) => { part.levels = [[0, 6], [600, 3]]; },
    record => { record.parts = []; },
    record => { record.levels = []; },
  ];
  for (const change of broken) assert.throws(() => parseLocalModel(modelFile(LOOK, change).buffer));
  // A layer without the painted data would cover everything.
  assert.throws(() => parseLocalModel(modelFile({ ...LOOK, layers: [LAYER] }).buffer), /model part/);
});

test('a texture file gives its mips, and a damaged one is refused', () => {
  const texture = parseLocalTexture(textureFile().buffer);
  assert.equal(texture.srgb, true);
  assert.deepEqual(texture.mips.map(({ width, data }) => [width, data.byteLength]), [[8, 64], [4, 16]]);
  assert.equal(texture.layers, 1);
  assert.throws(() => parseLocalTexture(textureFile(2).buffer), /texture header/);
  assert.throws(() => parseLocalTexture(textureFile().slice(0, 100).buffer));
  assert.throws(() => parseLocalTexture(new ArrayBuffer(4)));
});

test('a material asks for its base first and keeps one program for most looks', () => {
  const plain = localMaterial(LOOK);
  assert.deepEqual(plain.base, [COLOR]);
  assert.deepEqual(plain.details, [NORMAL]);
  assert.deepEqual(plain.material.map!.repeat.toArray(), [2, 1]);
  assert.deepEqual(plain.material.map!.offset.toArray(), [0, 0.5]);
  assert.equal(plain.material.color.g, 0.25);
  const program = (look: Look): string => localMaterial(look).material.customProgramCacheKey();
  assert.equal(program({ ...LOOK, map: null, emission: [1, 0, 0], metalness: 1, specularWorkflow: true }), program(LOOK));
  assert.notEqual(program({ ...LOOK, layers: [LAYER] }), program(LOOK));
  const glass = localMaterial({ ...LOOK, mode: 'blend', color: [1, 1, 1, 0.25] }).material;
  assert.equal(glass.transparent, true);
  assert.equal(glass.opacity, 0.25);
  assert.equal(localMaterial({ ...LOOK, doubleSided: true }).material.side, THREE.DoubleSide);
});

const asset = (url: string, extra: Partial<ModelAsset> = {}): ModelAsset => ({ url, bytes: 1, sha256: '0'.repeat(64), correction: 'mesh-z-negate', ...extra });
const downloaded: AssetCatalog = {
  version: 1, revision: 'set', prefabRevision: 'set', source: { url: 'https://example.test', revision: 'set' },
  gradeTokens: { '1': 'wood' }, skinTokens: {},
  models: { 'assets/Wall/Wood.glb': asset('models/wood.glb'), 'assets/old.glb': asset('models/old.glb') },
  bindings: { '1:wood': { model: 'assets/Wall/Wood.glb', match: 'alias' }, '2:default': { model: 'assets/old.glb', match: 'alias' }, '3:default': { model: 'assets/old.glb', match: 'alias' } },
  prefabs: {},
};
const local: LocalCatalog = {
  version: 1, stamp: '7-1', gradeTokens: {}, skinTokens: {},
  models: ['assets/new.glb', 'assets/wall/wood.glb'],
  bindings: { '1:wood': { model: 'assets/wall/wood.glb', match: 'alias' }, '2:default': { model: 'assets/new.glb', match: 'alias' }, '4:default': { model: 'assets/unlisted.glb', match: 'alias' } },
  prefabs: {},
};

test('both catalogs join, and the downloaded file stays as the reserve', () => {
  const { models, bindings } = mergeCatalogs(downloaded, local, 'rev');
  assert.deepEqual(models['assets/Wall/Wood.glb'], asset('models/wood.glb', { local: 'assets/wall/wood' }));
  assert.equal(bindings['1:wood'].model, 'assets/Wall/Wood.glb');
  assert.equal(bindings['2:default'].model, 'assets/new.glb', 'the choice of the game counts');
  assert.equal(models['assets/new.glb'].url, 'models/old.glb', 'with what the set shows as its reserve');
  assert.equal(models['assets/new.glb'].local, 'assets/new');
  assert.equal(models['assets/old.glb'].local, undefined);
  assert.equal(bindings['3:default'].model, 'assets/old.glb', 'only the set has it');
  assert.equal(bindings['4:default'], undefined);
});

test('the game alone is enough', () => {
  const { models, source, revision } = mergeCatalogs(undefined, local, 'rev');
  assert.deepEqual(models['assets/new.glb'], { url: '', bytes: 0, sha256: '', correction: 'none', local: 'assets/new' });
  assert.equal(source.revision, 'rev');
  assert.equal(revision, '7-1');
});

test('a local catalog with odd names is refused', () => {
  assert.equal(checkLocalCatalog(local), local);
  for (const change of [{ version: 2 }, { models: ['../secret.glb'] }, { models: ['assets/Upper.glb'] }, { stamp: 7 }, { bindings: undefined }]) {
    assert.throws(() => checkLocalCatalog({ ...local, ...change }), /invalid local catalog/);
  }
  assert.throws(() => checkLocalCatalog(null), /invalid local catalog/);
});

/** Run with a server that answers these paths and nothing else. */
async function serving(files: Record<string, Uint8Array<ArrayBuffer>>, run: (library: AssetLibrary, asked: string[]) => Promise<void>, models: Record<string, ModelAsset>): Promise<void> {
  const original = globalThis.fetch;
  const asked: string[] = [];
  globalThis.fetch = async (input: RequestInfo | URL) => {
    const { pathname } = new URL(String(input));
    asked.push(pathname);
    const file = files[pathname];
    return file ? new Response(file, { status: 200 }) : new Response('no', { status: 404 });
  };
  const library = new AssetLibrary({ ...downloaded, models, bindings: {} }, new URL('https://example.test/assets/'));
  try { await run(library, asked); } finally {
    library.dispose();
    globalThis.fetch = original;
  }
}

const LOCAL_ONLY: ModelAsset = { url: '', bytes: 0, sha256: '', correction: 'none', local: 'assets/a b' };
const MODEL_PATH = '/local/model/assets/a%20b';
const TEXTURE_PATH = `/local/texture/${COLOR.id}`;

test('a local model draws with its levels, and models share their textures', () => serving(
  { [MODEL_PATH]: modelFile(), '/local/model/assets/c': modelFile({ ...LOOK, name: 'other' }), [TEXTURE_PATH]: textureFile() },
  async (library, asked) => {
    const [handle, other] = await Promise.all([library.acquire('one'), library.acquire('two')]);
    assert.deepEqual(handle.levels.map(level => level.triangles), [2, 1]);
    assert.deepEqual(handle.bounds, { min: [0, 0, 0], max: [1, 1, 0] });
    const { parts: [part] } = modelParts(handle.scene, handle.model.correction);
    assert.deepEqual(part.levels.map(level => [level.drawRange.start, level.drawRange.count]), [[0, 6], [6, 3]]);
    assert.equal(part.levels[0].index, part.levels[1].index);
    assert.ok((part.material as THREE.MeshStandardMaterial).map instanceof THREE.CompressedTexture);
    assert.equal(asked.filter(path => path === TEXTURE_PATH).length, 1);
    handle.release();
    other.release();
  },
  { one: LOCAL_ONLY, two: { ...LOCAL_ONLY, local: 'assets/c' } },
));

test('a new texture size reaches a model that already shows', () => serving(
  { [MODEL_PATH]: modelFile(), [TEXTURE_PATH]: textureFile() },
  async (library, asked) => {
    const handle = await library.acquire('one');
    const { parts: [part] } = modelParts(handle.scene, handle.model.correction);
    const material = part.material as THREE.MeshStandardMaterial, before = material.map!;
    await library.setTextureShare(1);
    assert.equal(material.map, before);
    // The texture has eight pixels, so the limit of 256 changes nothing.
    await library.setTextureShare(0.5);
    assert.notEqual(material.map, before);
    assert.equal(material.map!.source, before.source, 'both share the memory on the card');
    await library.setTextureShare(1 / 128);
    assert.equal(asked.filter(path => path === TEXTURE_PATH).length, 2, 'a smaller one comes from the server, because the pixels have left the memory');
    assert.notEqual(material.map!.source, before.source);
    await library.setTextureShare(1);
    assert.equal(asked.filter(path => path === TEXTURE_PATH).length, 3, 'and so does a larger one');
    assert.equal((material.map!.image as { width: number }).width, 8);
    assert.equal(library.game!.usage.textures, 2, 'the old textures are given back');
    handle.release();
  },
  { one: LOCAL_ONLY },
));

test('a texture size that changes during the first load does not leave a model bare', () => serving(
  { [MODEL_PATH]: modelFile(), [TEXTURE_PATH]: textureFile() },
  async (library, asked) => {
    const load = library.acquire('one');
    while (!asked.includes(TEXTURE_PATH)) await new Promise(resolve => { setTimeout(resolve, 1); });
    void library.setTextureShare(2);
    void library.setTextureShare(4);
    const handle = await load;
    const { parts: [part] } = modelParts(handle.scene, handle.model.correction);
    assert.ok((part.material as THREE.MeshStandardMaterial).map);
    assert.ok(asked.filter(path => path === TEXTURE_PATH).length <= 3);
    handle.release();
  },
  { one: LOCAL_ONLY },
));

test('pixels that the graphics card has leave the memory, and come again after it was lost', () => serving(
  { [MODEL_PATH]: modelFile(), [TEXTURE_PATH]: textureFile() },
  async (library, asked) => {
    const held: number[] = [];
    const size = (texture: THREE.Texture): number => (texture.mipmaps as { data: Uint8Array }[]).reduce((sum, { data }) => sum + data.byteLength, 0);
    library.onTexture = async texture => { held.push(size(texture)); };
    const handle = await library.acquire('one');
    const { parts: [part] } = modelParts(handle.scene, handle.model.correction);
    const material = part.material as THREE.MeshStandardMaterial, before = material.map!.source;
    assert.equal(held[0], 80);
    assert.equal(size(material.map!), 0);
    assert.equal(material.map!.mipmaps!.length, 2);
    await library.restore();
    assert.notEqual(material.map!.source, before);
    assert.equal(asked.filter(path => path === TEXTURE_PATH).length, 2);
    handle.release();
  },
  { one: LOCAL_ONLY },
));

test('a local model that loads ahead is ready at its first use', () => serving(
  { [MODEL_PATH]: modelFile(), [TEXTURE_PATH]: textureFile() },
  async (library, asked) => {
    const ready = new Promise<THREE.Group>(resolve => { library.onLoaded = resolve; });
    library.prepare('one', LOAD_PRIORITY.common);
    const root = await ready;
    const { parts: [part] } = modelParts(root, 'none');
    // The place in the draw order follows the model, not the time of loading.
    assert.equal(typeof part.material.userData.drawOrder, 'number');
    assert.equal(part.levels[0].userData.drawOrder, part.levels[1].userData.drawOrder);
    assert.deepEqual(library.loadedBounds('one'), { min: [0, 0, 0], max: [1, 1, 0] });
    const requests = asked.length;
    const handle = await library.acquire('one');
    assert.equal(handle.scene, root);
    assert.equal(asked.length, requests);
    handle.release();
  },
  { one: LOCAL_ONLY },
));

test('a missing or damaged local model falls back to the downloaded file', () => serving(
  { [MODEL_PATH]: modelFile().slice(0, 40), [TEXTURE_PATH]: textureFile() },
  async (library, asked) => {
    await assert.rejects(library.acquire('one'), 'nothing else to show');
    // The set's file is missing too, but it was asked for.
    await assert.rejects(library.acquire('two'), /404/);
    assert.ok(asked.includes('/assets/models/wood.glb'));
  },
  { one: LOCAL_ONLY, two: asset('models/wood.glb', { local: 'assets/a b' }) },
));

test('a model whose texture is missing counts as failed', () => serving(
  { [MODEL_PATH]: modelFile() },
  library => assert.rejects(library.acquire('one')),
  { one: LOCAL_ONLY },
));

const MATERIAL = 'c'.repeat(32);
const PAINT: TextureUse = { ...COLOR, id: `k7-${'d'.repeat(32)}s` };
const PAINT_PATH = `/local/texture/${PAINT.id}`;
const skinFile = (value: unknown): Uint8Array<ArrayBuffer> => new TextEncoder().encode(JSON.stringify(value));
const painted = skinFile({ item: 'box', paints: [{ material: MATERIAL, look: { ...LOOK, map: PAINT } }] });
const skinnable = modelFile(LOOK, record => { record.materialIds = [MATERIAL]; });

test('a skin gives a model other materials on the same geometry', () => serving(
  { [MODEL_PATH]: skinnable, [TEXTURE_PATH]: textureFile(), [PAINT_PATH]: textureFile(), '/local/skin/77': painted },
  async (library, asked) => {
    const [plain, dressed, again] = await Promise.all(['one', 'one|skin:77', 'one|skin:77'].map(key => library.acquire(key)));
    const [part] = modelParts(plain.scene, 'none').parts, [other] = modelParts(dressed.scene, 'none').parts;
    assert.equal(again.scene, dressed.scene);
    assert.equal(other.geometry, part.geometry);
    assert.equal(other.levels, part.levels);
    assert.notEqual(other.material, part.material);
    assert.equal(dressed.skinMissing, undefined);
    assert.deepEqual(dressed.bounds, plain.bounds);
    for (const path of [MODEL_PATH, PAINT_PATH, '/local/skin/77']) assert.equal(asked.filter(name => name === path).length, 1, path);

    // The same skin for a mesh that the caller draws, such as clothes on a body.
    const materials = (await library.skinMaterials('77', ['e'.repeat(32), MATERIAL]))!;
    assert.deepEqual(materials.materials, [undefined, other.material]);
    materials.release();
    materials.release();
    let freed = false;
    part.geometry.addEventListener('dispose', () => { freed = true; });
    for (const handle of [plain, dressed, again]) handle.release();
    assert.equal(freed, false, 'an idle model keeps its geometry');
  },
  { one: LOCAL_ONLY },
));

test('a skin that the game does not have leaves the usual look', () => serving(
  { [MODEL_PATH]: skinnable, [TEXTURE_PATH]: textureFile(), '/local/skin/78': painted },
  async library => {
    const plain = await library.acquire('one');
    // Neither the skin itself nor one of its pictures may be there.
    for (const id of ['77', '78']) {
      const handle = await library.acquire(`one|skin:${id}`);
      assert.equal(handle.skinMissing, true, id);
      assert.equal(modelParts(handle.scene, 'none').parts[0].material, modelParts(plain.scene, 'none').parts[0].material);
      handle.release();
    }
    assert.equal(await library.skinMaterials('77', [MATERIAL]), undefined);
    assert.equal(await library.skinMaterials('0', [MATERIAL]), undefined);
    plain.release();
  },
  { one: LOCAL_ONLY },
));

test('a skin can put another model in the place of the item', () => serving(
  {
    [MODEL_PATH]: skinnable, [TEXTURE_PATH]: textureFile(), '/local/model/assets/c': modelFile({ ...LOOK, name: 'other' }),
    '/local/skin/9': skinFile({ item: 'box', paints: [], redirect: { item: 'chest', entity: 'assets/c.prefab', world: null } }),
    '/local/skin/10': skinFile({ item: 'box', paints: [], redirect: { item: 'gone', entity: 'assets/gone.prefab', world: null } }),
  },
  async library => {
    const [plain, chest, gone] = await Promise.all(['one', 'one|skin:9', 'one|skin:10'].map(key => library.acquire(key)));
    const other = await library.acquire('game:assets/c');
    assert.equal(chest.scene, other.scene);
    assert.equal(gone.scene, plain.scene, 'the item itself is the reserve');
    assert.equal((await library.skinMaterials('9', []))?.redirect?.item, 'chest');
    for (const handle of [plain, chest, gone, other]) handle.release();
  },
  { one: LOCAL_ONLY },
));

test('a texture stays when another limit gives the same picture', () => {
  assert.ok(samePicture(8, 512, 256), 'small enough for both');
  assert.ok(samePicture(128, 512, 1024), 'the game has nothing finer');
  assert.ok(!samePicture(512, 512, 1024), 'there may be a finer one');
  assert.ok(!samePicture(512, 512, 256), 'too large');
});
