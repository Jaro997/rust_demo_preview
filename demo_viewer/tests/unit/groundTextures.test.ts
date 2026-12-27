import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import * as THREE from 'three';
import { BLOCKS, parseLocalTexture } from '../../src/scene/localFiles.ts';
import { LAYER_PICTURES, MAX_SHEETS, ROAD_PICTURE } from '../../src/scene/world/builtinShaders.ts';
import { GROUND_GLSL, GROUND_LAYERS, builtinGroundTextures, layeredTexture, loadGroundTextures } from '../../src/scene/world/groundTextures.ts';

/** A texture file with one mip of 4x4 pixels, whose blocks hold the number of the layer. */
function file(format: number, layers = 0, srgb = 1): Uint8Array<ArrayBuffer> {
  const images = Math.max(1, layers);
  const block = format === BLOCKS.BC4 ? 8 : 16;
  const bytes = new Uint8Array(48 + images * block);
  bytes.set(new Uint8Array(new Uint32Array([0x54504452, 1, format, srgb, 1, layers, 0, 0, 4, 4, 48, images * block]).buffer));
  for (let layer = 0; layer < images; layer++) bytes.fill(layer, 48 + layer * block, 48 + (layer + 1) * block);
  return bytes;
}

const FILES: Readonly<Record<string, Uint8Array<ArrayBuffer>>> = {
  '/local/ground/layers?limit=1024': file(BLOCKS.BC3, 16),
  '/local/ground/road-color?limit=2048': file(BLOCKS.BC7),
  '/local/ground/road-normal?limit=2048': file(BLOCKS.BC5, 0, 0),
  '/local/ground/road-smoothness?limit=2048': file(BLOCKS.BC4, 0, 0),
};

interface Seen { uploads: (number[] | string)[]; draws: number; target: THREE.WebGLRenderTarget | null; autoClear: boolean }

/** A renderer that notes what it is asked to do. */
function fakeRenderer(extensions = true): { renderer: THREE.WebGLRenderer; seen: Seen; canvas: EventTarget } {
  const canvas = new EventTarget();
  const seen: Seen = { uploads: [], draws: 0, target: new THREE.WebGLRenderTarget(1, 1), autoClear: true };
  const renderer = {
    domElement: canvas,
    extensions: { has: () => extensions },
    state: { buffers: { color: { setMask: () => {} } } },
    getContext: () => ({ COLOR: 6144, clearBufferfv: () => { seen.draws++; } }),
    getRenderTarget: () => seen.target, getActiveCubeFace: () => 0, getActiveMipmapLevel: () => 0,
    get autoClear() { return seen.autoClear; },
    set autoClear(value: boolean) { seen.autoClear = value; },
    initRenderTarget: () => {},
    setRenderTarget: (target: THREE.WebGLRenderTarget | null) => { seen.target = target; },
    render: () => { seen.draws++; },
    compileAsync: () => Promise.resolve(),
    initTexture: (texture: THREE.Texture) => {
      if (!(texture instanceof THREE.CompressedArrayTexture)) { seen.uploads.push('plain'); return; }
      seen.uploads.push([...texture.layerUpdates]);
      texture.clearLayerUpdates();
    },
  };
  return { renderer: renderer as unknown as THREE.WebGLRenderer, seen, canvas };
}

const realFetch = globalThis.fetch;
function serve(files: Readonly<Record<string, Uint8Array<ArrayBuffer>>>): void {
  (globalThis as { document?: unknown }).document = { baseURI: 'http://viewer.test/' };
  globalThis.fetch = (input, init) => {
    init?.signal?.throwIfAborted();
    const url = new URL(String(input));
    const body = files[url.pathname + url.search];
    return Promise.resolve(body ? new Response(body, { headers: { 'Content-Length': String(body.byteLength) } }) : new Response('no', { status: 404 }));
  };
}
afterEach(() => {
  globalThis.fetch = realFetch;
  delete (globalThis as { document?: unknown }).document;
});

test('every layer has its look for all five biomes', () => {
  assert.equal(GROUND_LAYERS.length, 8);
  for (const { tiling, tint, overlay } of GROUND_LAYERS) {
    assert.ok(tiling >= 1 && tiling <= 10);
    assert.equal(tint.length, 5);
    assert.equal(overlay.length, 5);
    assert.ok(tint.flat().every(value => value > 0 && value <= 1));
    assert.ok(overlay.every(item => !item || (item.factor > 0 && item.opacity > 0)));
  }
});

test('the built-in pictures repeat and fit into the sheets', () => {
  assert.equal(LAYER_PICTURES.length, GROUND_LAYERS.length);
  for (const { sheets, join } of [...LAYER_PICTURES, ROAD_PICTURE]) {
    assert.ok(sheets.length <= MAX_SHEETS);
    assert.equal(sheets[0].warp, undefined, 'the first sheet bends the others');
    for (const sheet of sheets) {
      assert.ok(sheet.periods.flat().every(Number.isInteger));
      assert.ok(Number.isInteger(sheet.shear ?? 0));
      assert.equal(sheet.periods.length, sheet.kind === 'cloud' ? 4 : 1);
    }
    const used = [...join.matchAll(/SHEET\( (\d) \)/g)].map(match => Number(match[1]));
    assert.ok(Math.max(...used) < sheets.length);
  }
});

test('a texture array keeps its layers and refuses another packing', () => {
  const texture = layeredTexture(parseLocalTexture(file(BLOCKS.BC3, 16).buffer));
  assert.equal((texture.image as { depth: number }).depth, 16);
  assert.equal(texture.colorSpace, THREE.SRGBColorSpace);
  assert.equal(texture.wrapS, THREE.RepeatWrapping);
  assert.throws(() => layeredTexture(parseLocalTexture(file(BLOCKS.BC3, 8).buffer)), /unknown ground/);
  assert.throws(() => layeredTexture(parseLocalTexture(file(BLOCKS.BC7, 16).buffer)), /unknown ground/);
  assert.throws(() => parseLocalTexture(file(BLOCKS.BC3, 65).buffer), /texture header/);
});

test('the textures of the game go to the card one layer at a time', async () => {
  serve(FILES);
  const { renderer, seen } = fakeRenderer();
  const before = seen.target;
  const textures = await loadGroundTextures(renderer, new AbortController().signal, 1);
  assert.ok(textures);
  assert.equal(textures.source, 'game');
  assert.equal(textures.albedo, textures.normal);
  assert.equal(textures.glsl, GROUND_GLSL);
  assert.deepEqual(seen.uploads, [...Array.from({ length: 16 }, (_, layer) => [layer]), 'plain', 'plain', 'plain']);
  assert.equal(seen.target, before);
  assert.equal(seen.autoClear, true);
  textures.dispose();
});

test('without a game or its formats there are no textures', async () => {
  const { signal } = new AbortController();
  serve({});
  assert.equal(await loadGroundTextures(fakeRenderer().renderer, signal, 1), null);
  serve(FILES);
  assert.equal(await loadGroundTextures(fakeRenderer(false).renderer, signal, 1), null);
  serve({ ...FILES, '/local/ground/layers?limit=1024': new Uint8Array(100) });
  assert.equal(await loadGroundTextures(fakeRenderer().renderer, signal, 1), null);
});

test('loading stops when it is no longer wanted', async () => {
  serve(FILES);
  const request = new AbortController();
  const { renderer, seen } = fakeRenderer();
  const load = loadGroundTextures(renderer, request.signal, 1);
  setTimeout(() => { request.abort(); }, 40);
  await assert.rejects(load, { name: 'AbortError' });
  assert.ok(seen.uploads.length < 19);
});

test('the built-in textures are there at once and drawn again after a lost context', async () => {
  const { renderer, seen, canvas } = fakeRenderer();
  const before = seen.target;
  const textures = builtinGroundTextures(renderer);
  assert.equal(textures.source, 'builtin');
  assert.ok(seen.draws > 0);
  assert.equal(seen.target, before);
  await textures.ready;
  const complete = seen.draws;
  canvas.dispatchEvent(new Event('webglcontextrestored'));
  assert.ok(seen.draws > complete);
  textures.dispose();
  const stopped = seen.draws;
  await new Promise(resolve => { setTimeout(resolve, 40); });
  assert.equal(seen.draws, stopped);
  canvas.dispatchEvent(new Event('webglcontextrestored'));
  assert.equal(seen.draws, stopped);
});
