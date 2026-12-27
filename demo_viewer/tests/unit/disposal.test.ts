import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { LabelRenderer } from '../../src/scene/labelRenderer.ts';
import { LabelRows } from '../../src/scene/labelRows.ts';
import { ReplayScene } from '../../src/scene/replayScene.ts';
import { entity, snapshot, tick } from './sceneFixtures.ts';
import type { AssetCatalog } from '../../src/scene/assets.ts';
import type { LabelSettings } from '../../src/scene/labels.ts';
import type { EntityVisual } from '../../src/scene/entityVisual.ts';

function fakeContext(): CanvasRenderingContext2D {
  return {
    canvas: { width: 512, height: 48 }, fillStyle: '', strokeStyle: '', font: '', textAlign: '', textBaseline: '', lineWidth: 1,
    clearRect() {}, fillRect() {}, strokeRect() {}, fillText() {}, drawImage() {},
    measureText: (text: string) => ({ width: text.length * 10 }) as TextMetrics,
  } as unknown as CanvasRenderingContext2D;
}

function fakeCanvas(): HTMLCanvasElement {
  return {
    width: 512, height: 48, clientWidth: 100, clientHeight: 100,
    addEventListener() {}, removeEventListener() {},
    getContext: (kind: string) => kind === '2d' ? fakeContext() : null,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 100 }),
    setPointerCapture() {}, releasePointerCapture() {}, hasPointerCapture: () => false,
  } as unknown as HTMLCanvasElement;
}

/** Install the DOM surface that the scene and label code touch on construction. */
function installDom(): () => void {
  const globals = globalThis as unknown as Record<string, unknown>;
  const saved = {
    document: globals.document, window: globals.window,
    ResizeObserver: globals.ResizeObserver, devicePixelRatio: globals.devicePixelRatio,
    fetch: globals.fetch,
  };
  globals.document = {
    baseURI: 'http://localhost/', activeElement: null, hidden: false,
    addEventListener() {}, removeEventListener() {},
    createElement: () => fakeCanvas(),
  };
  globals.window = { addEventListener() {}, removeEventListener() {} };
  globals.ResizeObserver = class {
    observe() {}
    disconnect() {}
  };
  globals.devicePixelRatio = 1;
  globals.fetch = async () => new Response('', { status: 404 });
  return () => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete globals[key];
      else globals[key] = value;
    }
  };
}

/** What the drawing of the sky's and the ground's own pictures asks of a renderer. */
const bakes = {
  domElement: fakeCanvas(), getRenderTarget: () => null, setRenderTarget() {}, initRenderTarget() {}, getActiveCubeFace: () => 0, getActiveMipmapLevel: () => 0,
  compileAsync: async () => {}, compile() {}, clear() {}, shadowMap: {}, properties: { get: () => ({}) },
  getContext: () => ({ blitFramebuffer() {} }), state: { buffers: { depth: { getReversed: () => false } }, setScissorTest() {}, bindFramebuffer() {} },
};

function visual(): EntityVisual {
  return {
    entity: '1:0', name: 'Wall', category: 'building', prefabId: 1, position: [0, 0, -10],
    clanId: null, selected: false, proxy: false, rendered: true, rawModel: null,
    renderKey: '1:0/visual:1', referenceProxy: false, placement: 'verified',
  };
}

test('the labels leave the picture with their replay, and release what they hold at the end', () => {
  const restore = installDom();
  try {
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 1000);
    camera.updateMatrixWorld();
    const settings: LabelSettings = {
      annotations: true, playerLabelsVisible: true,
      playerFullLabelDistance: 100, playerLabelDistance: 500,
      playerGearVisible: false, playerBeltVisible: false,
    };
    const painted: number[][] = [];
    const renderer = {
      ...bakes, capabilities: { maxTextureSize: 4096 }, initTexture() {}, state: { bindTexture() {}, pixelStorei() {} },
      getContext: () => ({ texSubImage2D: (...numbers: number[]) => { painted.push(numbers.slice(2, 6)); } }),
    } as unknown as THREE.WebGLRenderer;
    let rows = [visual(), { ...visual(), entity: '2:0', name: 'Door', position: [0, 0, -5] as [number, number, number] }];
    const labels = new LabelRenderer({
      scene, renderer, canvas: fakeCanvas(), camera,
      entities: () => [new LabelRows().fill(rows)], hidden: () => false, snapshotRow: () => undefined,
    });
    const mesh = scene.children[0] as THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>;
    labels.draw(settings);
    assert.equal(mesh.visible && mesh.geometry.instanceCount, 2, 'one mesh draws both labels');
    const place = mesh.geometry.getAttribute('place');
    assert.deepEqual([place.getZ(0), place.getZ(1)], [-10, -5], 'the nearest one covers the other');
    assert.equal(painted.length, 2);
    assert.notDeepEqual(painted[0], painted[1], 'each has its own area');
    labels.draw(settings);
    assert.equal(painted.length, 2, 'a picture that stays is not painted again');
    rows = [visual()];
    labels.draw(settings);
    assert.equal(mesh.geometry.instanceCount, 1);

    labels.remove();
    assert.equal(mesh.visible, false);
    const disposed: string[] = [];
    (mesh.material.uniforms.sheet.value as THREE.Texture).addEventListener('dispose', () => { disposed.push('texture'); });
    mesh.geometry.addEventListener('dispose', () => { disposed.push('geometry'); });
    labels.dispose();
    assert.deepEqual(disposed, ['texture', 'geometry']);
    assert.equal(scene.children.length, 0);
  } finally {
    restore();
  }
});

test('ReplayScene.dispose releases its renderer and observer', () => {
  const restore = installDom();
  try {
    let disposed = false;
    const renderer = {
      ...bakes,
      extensions: { has: () => false },
      toneMapping: 0, outputColorSpace: '', setPixelRatio() {}, setSize() {}, setOpaqueSort() {}, setTransparentSort() {},
      render() {}, compile() {}, info: { programs: [] }, dispose() { disposed = true; },
      capabilities: { getMaxAnisotropy: () => 1 },
    } as unknown as THREE.WebGLRenderer;
    class FakeObserver {
      disconnected = false;
      observe() {}
      disconnect() { this.disconnected = true; }
    }
    const globals = globalThis as unknown as Record<string, unknown>;
    const observer = new FakeObserver();
    globals.ResizeObserver = class {
      observe() {}
      disconnect() { observer.disconnect(); }
    };
    const scene = new ReplayScene(fakeCanvas(), () => false, renderer);
    scene.dispose();
    assert.equal(disposed, true, 'the renderer is disposed');
    assert.equal(observer.disconnected, true, 'the resize observer is disconnected');
  } finally {
    restore();
  }
});

test('models that are only loaded ahead wait for the first picture', async () => {
  const restore = installDom();
  try {
    const requests: string[] = [];
    let pictures = 0;
    const base = JSON.parse(readFileSync(new URL('../fixtures/catalog.json', import.meta.url), 'utf8')) as AssetCatalog;
    const [folder, box] = ['models/494242bdeae9', Object.values(base.models)[0]];
    const models = {
      ...base,
      models: Object.fromEntries(['shown', 'ahead'].map(name => [`${folder}/${name}.glb`, { ...box, url: `${folder}/${name}.glb` }])),
      bindings: { '123:default': { model: `${folder}/shown.glb`, match: 'alias' }, '124:default': { model: `${folder}/ahead.glb`, match: 'alias' } },
      prefabs: { ...base.prefabs, 124: { ...base.prefabs[123], name: 'barrel' } },
    };
    (globalThis as unknown as Record<string, unknown>).fetch = (url: URL) => {
      const name = String(url).split('/').pop() ?? '';
      if (name === 'catalog.json') return Promise.resolve(new Response(JSON.stringify(models), { headers: { 'content-length': String(JSON.stringify(models).length) } }));
      requests.push(name);
      return Promise.resolve(new Response('', { status: 404 }));
    };
    const renderer = {
      ...bakes,
      extensions: { has: () => false }, toneMapping: 0, outputColorSpace: '', setPixelRatio() {}, setSize() {}, setOpaqueSort() {}, setTransparentSort() {},
      render() { pictures++; }, dispose() {}, info: { programs: [] },
      capabilities: { getMaxAnisotropy: () => 1 },
    } as unknown as THREE.WebGLRenderer;
    const scene = new ReplayScene(fakeCanvas(), () => false, renderer);
    scene.reset();
    assert.equal(await scene.catalogLoad, null);
    scene.prepareModels([[124, null, '0']]);
    scene.update(0);
    await tick();
    assert.deepEqual(requests, [], 'an empty page does not load for the open replay yet');

    scene.expectTerrain();
    scene.setSnapshot(snapshot([entity('1:0', 123)]));
    scene.update(0);
    await tick();
    assert.deepEqual(requests, ['shown.glb'], 'the first picture loads what it shows');
    assert.ok(pictures > 0);
    scene.update(0);
    await tick();
    assert.deepEqual(requests, ['shown.glb'], 'the terrain of a live demo comes before models that are not on screen');
    await scene.setTerrain(null);
    scene.update(0);
    await tick();
    assert.deepEqual(requests.slice(0, 2), ['shown.glb', 'ahead.glb']);
    scene.dispose();
  } finally {
    restore();
  }
});
