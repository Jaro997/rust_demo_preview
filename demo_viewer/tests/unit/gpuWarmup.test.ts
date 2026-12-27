import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { LOAD_PRIORITY } from '../../src/scene/loadQueue.ts';
import { GpuWarmup } from '../../src/scene/gpuWarmup.ts';

function setup() {
  const compiled: THREE.InstancedMesh[] = [];
  const uploaded: THREE.Texture[] = [];
  const programs: { ready: boolean; reads: number; isReady(): boolean; getUniforms(): void }[] = [];
  const renderer = {
    compile: (group: THREE.Object3D) => { compiled.push(...group.children as THREE.InstancedMesh[]); return new Set<THREE.Material>(); },
    initTexture: (texture: THREE.Texture) => { uploaded.push(texture); },
    info: { programs },
  } as unknown as ConstructorParameters<typeof GpuWarmup>[0];
  return { compiled, uploaded, programs, warmup: new GpuWarmup(renderer, new THREE.Scene(), new THREE.Camera()) };
}

function model(...materials: THREE.Material[]): THREE.Group {
  const root = new THREE.Group();
  for (const material of materials) root.add(new THREE.Mesh(new THREE.BoxGeometry(), material));
  return root;
}

test('each kind of material is compiled once, as an instanced mesh with colours', () => {
  const { compiled, uploaded, warmup } = setup();
  const plain = new THREE.MeshStandardMaterial();
  warmup.add(model(plain, new THREE.MeshStandardMaterial({ color: 0xff0000 })));
  assert.deepEqual(compiled.map(mesh => mesh.material), [plain]);
  assert.ok(compiled[0].isInstancedMesh && compiled[0].instanceColor);
  const mapped = new THREE.MeshStandardMaterial({ map: new THREE.Texture() });
  const cut = new THREE.MeshStandardMaterial({ map: new THREE.Texture(), alphaTest: 0.5 });
  warmup.add(model(mapped, plain, cut));
  assert.deepEqual(compiled.slice(1).map(mesh => mesh.material), [mapped, cut]);
  assert.deepEqual(uploaded, []);
  warmup.step();
  assert.deepEqual(uploaded, [mapped.map, cut.map]);
});

test('normal maps of two and of four channels are kinds of their own', () => {
  const { compiled, warmup } = setup();
  const packed = new THREE.Texture();
  packed.format = THREE.RED_GREEN_RGTC2_Format;
  const two = new THREE.MeshStandardMaterial({ normalMap: packed });
  const four = new THREE.MeshStandardMaterial({ normalMap: new THREE.Texture() });
  warmup.add(model(two, four));
  assert.deepEqual(compiled.map(mesh => mesh.material), [two, four]);
});

test('a frame uploads about one large texture, and none of an unloaded model', () => {
  const { uploaded, warmup } = setup();
  const sized = (size: number): THREE.Texture => Object.assign(new THREE.Texture(), { image: { width: size, height: size } });
  const [large, gone, small, tiny, last] = [sized(1024), sized(256), sized(256), sized(256), sized(512)];
  warmup.add(model(...[large, gone, small, tiny, last, large].map(map => new THREE.MeshStandardMaterial({ map }))));
  gone.dispose();
  warmup.step();
  assert.deepEqual(uploaded, [large]);
  warmup.step();
  assert.deepEqual(uploaded, [large, small, tiny]);
  warmup.step();
  warmup.step();
  assert.deepEqual(uploaded, [large, small, tiny, last]);
});

test('while the page waits for the picture, a frame takes many textures', () => {
  const { uploaded, warmup } = setup();
  for (let i = 0; i < 40; i++) void warmup.upload(Object.assign(new THREE.Texture(), { image: { width: 256, height: 256 } }));
  warmup.step();
  const usual = uploaded.length;
  warmup.step(true);
  assert.ok(uploaded.length - usual > 4 * usual);
});

test('textures of players go first, then their details, then the world', () => {
  const { uploaded, warmup } = setup();
  const sized = (size: number): THREE.Texture => Object.assign(new THREE.Texture(), { image: { width: size, height: size } });
  const [world, detail, face, coat, hat] = [sized(512), sized(512), sized(1024), sized(1024), sized(512)];
  void warmup.upload(world);
  void warmup.upload(detail, LOAD_PRIORITY.peopleDetails);
  for (const texture of [face, coat, hat]) void warmup.upload(texture, LOAD_PRIORITY.people);
  warmup.step();
  assert.deepEqual(uploaded, [face, coat], 'more of players in one frame than of the world');
  for (let i = 0; i < 3; i++) warmup.step();
  assert.deepEqual(uploaded, [face, coat, hat, detail, world]);
});

test('a busy graphics card gets the textures of three frames and no more', () => {
  const { uploaded, warmup } = setup();
  const gl = { UNSIGNALED: 0, state: 0, fenceSync: () => ({}), deleteSync() {}, getSyncParameter() { return this.state; } };
  Object.assign((warmup as unknown as { renderer: object }).renderer, { getContext: () => gl });
  const textures = [0, 1, 2, 3].map(() => Object.assign(new THREE.Texture(), { image: { width: 1024, height: 1024 } }));
  for (const texture of textures) void warmup.upload(texture);
  for (let i = 0; i < 5; i++) warmup.step();
  assert.deepEqual([uploaded, warmup.uploadsDone()], [textures.slice(0, 3), false]);
  gl.state = 1;
  warmup.step();
  assert.deepEqual(uploaded, textures);
});

test('a texture that becomes urgent moves ahead, and none is uploaded twice', async () => {
  const { uploaded, warmup } = setup();
  const sized = (): THREE.Texture => Object.assign(new THREE.Texture(), { image: { width: 1024, height: 1024 } });
  const [first, wall] = [sized(), sized()];
  let done = 0;
  void warmup.upload(first);
  void warmup.upload(wall, LOAD_PRIORITY.common).then(() => { done++; });
  void warmup.upload(wall, LOAD_PRIORITY.walls).then(() => { done++; });
  warmup.step();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(uploaded, [wall]);
  assert.equal(done, 2);
  warmup.add(model(new THREE.MeshStandardMaterial({ map: wall })));
  warmup.step();
  warmup.step();
  assert.deepEqual(uploaded, [wall, first]);
  wall.dispose();
  void warmup.upload(wall);
  warmup.step();
  assert.deepEqual(uploaded, [wall, first, wall], 'a disposed texture has left the GPU');
});

test('a step reads one finished shader once', () => {
  const { programs, warmup } = setup();
  const program = (ready: boolean) => ({ ready, reads: 0, isReady() { return this.ready; }, getUniforms() { this.reads++; } });
  programs.push(program(false), program(true), program(true));
  const reads = (): number[] => programs.map(entry => entry.reads);
  warmup.step();
  assert.deepEqual(reads(), [0, 1, 0]);
  warmup.step();
  warmup.step();
  assert.deepEqual(reads(), [0, 1, 1]);
  programs[0].ready = true;
  warmup.step();
  warmup.step();
  assert.deepEqual(reads(), [1, 1, 1]);
});

test('a model waits for its shader, and a texture for its upload', async () => {
  const { programs, warmup } = setup();
  const program = { ready: false, reads: 0, usedTimes: 1, isReady() { return this.ready; }, getUniforms() { this.reads++; } };
  const inner = (warmup as unknown as { renderer: { compile: () => void } }).renderer;
  inner.compile = () => { if (!programs.length) programs.push(program); };
  const done: string[] = [];
  void warmup.add(model(new THREE.MeshStandardMaterial()))?.then(() => { done.push('first'); });
  void warmup.add(model(new THREE.MeshStandardMaterial()))?.then(() => { done.push('second'); });
  void warmup.upload(new THREE.Texture()).then(() => { done.push('texture'); });
  warmup.step();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(done, ['texture']);
  program.ready = true;
  warmup.step();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(done, ['texture', 'first', 'second']);
  assert.equal(program.usedTimes, 2, 'the shader outlives its materials');
  assert.equal(warmup.add(model(new THREE.MeshStandardMaterial())), undefined);
});

test('only block textures go without reserved memory, plain pixels like the ones of a holo sight would stay empty', () => {
  const { warmup } = setup();
  const reserved: string[] = [];
  const gl = Object.create({ texStorage2D: () => { reserved.push('memory'); }, texParameteri: () => {}, fenceSync: () => null }) as { texStorage2D: (...args: number[]) => void };
  Object.assign((warmup as unknown as { renderer: object }).renderer, { getContext: () => gl, initTexture: () => { gl.texStorage2D(0); } });
  const texture = (format: THREE.AnyPixelFormat): THREE.Texture => new THREE.CompressedTexture([{ data: new Uint8Array(16), width: 2, height: 2 }], 2, 2, format as THREE.CompressedPixelFormat);
  void warmup.upload(texture(THREE.RGBA_BPTC_Format));
  warmup.step();
  assert.deepEqual(reserved, []);
  void warmup.upload(texture(THREE.RGBAFormat));
  warmup.step();
  assert.deepEqual(reserved, ['memory']);
});
