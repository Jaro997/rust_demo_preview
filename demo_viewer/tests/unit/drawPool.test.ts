import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { DrawPool, FULL_SIZE, PooledSet, PoolStage, Space, type PoolMesh } from '../../src/scene/drawPool.ts';
import type { ModelPart } from '../../src/scene/modelParts.ts';

interface Buffer { target: number; bytes: Uint8Array }

/** The part of WebGL that the pool uses. Like a browser, it refuses to use a buffer
 * for indices that was made for something else. */
function fakeContext() {
  const buffers = new Set<Buffer>();
  const bound = new Map<number, Buffer | null>();
  const calls: { counts: number[]; starts: number[]; instances: number[] }[] = [];
  let extensions = 0;
  const gl = {
    ARRAY_BUFFER: 1, ELEMENT_ARRAY_BUFFER: 2, STATIC_DRAW: 3, VERTEX_ARRAY_BINDING: 4, TRIANGLES: 5,
    FLOAT: 10, SHORT: 11, UNSIGNED_BYTE: 12, UNSIGNED_SHORT: 13, UNSIGNED_INT: 14,
    createBuffer: (): Buffer => { const made = { target: 0, bytes: new Uint8Array(0) }; buffers.add(made); return made; },
    deleteBuffer: (buffer: Buffer) => { buffers.delete(buffer); },
    bindBuffer: (target: number, buffer: Buffer) => {
      buffer.target ||= target;
      assert.equal(buffer.target === 2, target === 2, 'indices and vertices need buffers of their own');
      bound.set(target, buffer);
    },
    bufferData: (target: number, bytes: number) => { bound.get(target)!.bytes = new Uint8Array(bytes); },
    bufferSubData: (target: number, at: number, data: Float32Array | Uint32Array) => {
      bound.get(target)!.bytes.set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength), at);
    },
    getParameter: () => null,
    bindVertexArray() {},
    uniform1i() {},
    getExtension: () => {
      extensions++;
      return { multiDrawElementsInstancedWEBGL: (_mode: number, counts: Int32Array, _a: number, _type: number, starts: Int32Array, _b: number, instances: Int32Array, _c: number, draws: number) => {
        calls.push({ counts: [...counts.subarray(0, draws)], starts: [...starts.subarray(0, draws)], instances: [...instances.subarray(0, draws)] });
      } };
    },
  };
  return { gl: gl as unknown as WebGL2RenderingContext, buffers, calls, extensions: () => extensions };
}

function part(material: THREE.Material, corners: readonly number[] = [0, 1, 2]): ModelPart {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(Float32Array.from({ length: 9 }, (_, i) => i), 3));
  geometry.setIndex([...corners]);
  return { geometry, levels: [geometry], material } as unknown as ModelPart;
}

function shown(...slots: number[]): PooledSet {
  const set = new PooledSet();
  set.write(Int32Array.from(slots), slots.length, 0);
  return set;
}

function draw(mesh: PoolMesh, gl: WebGL2RenderingContext): { calls: number; triangles: number } {
  const info = { render: { calls: 0, triangles: 0 } };
  const uniforms = { map: { poolBase: { addr: {} } } };
  const renderer = { getContext: () => gl, info, properties: { get: () => ({ currentProgram: { getUniforms: () => uniforms } }) } };
  mesh.onAfterRender(renderer as unknown as THREE.WebGLRenderer, new THREE.Scene(), new THREE.Camera(), mesh.geometry, mesh.material as THREE.Material);
  return info.render;
}

const bufferOf = (mesh: PoolMesh, name: string): Buffer =>
  ((name === 'index' ? mesh.geometry.index : mesh.geometry.getAttribute(name)) as unknown as { buffer: Buffer }).buffer;

test('a space gives parts out and joins them again', () => {
  const space = new Space(10);
  assert.deepEqual([space.take(4), space.take(4), space.take(4)], [0, 4, -1]);
  space.give(0, 4);
  space.give(4, 4);
  assert.equal(space.take(10), 0);
  assert.equal(space.take(1), -1);
  space.extend(10, 5);
  assert.equal(space.take(5), 10);
});

test('models with one material draw with one call', () => {
  const { gl, calls } = fakeContext();
  const pool = new DrawPool(gl);
  const material = new THREE.MeshStandardMaterial();
  const first = shown(3, 5), second = shown(7);
  pool.add(first, [part(material)], 0, 0);
  pool.add(second, [part(material, [2, 1, 0])], 0, 0);
  pool.compose();
  assert.equal(pool.root.children.length, 1);
  const mesh = pool.root.children[0] as PoolMesh;
  assert.deepEqual(draw(mesh, gl), { calls: 1, triangles: 3 });
  assert.deepEqual(calls, [{ counts: [3, 3], starts: [0, 12], instances: [2, 1] }]);
  // The second model uses its own vertices.
  assert.deepEqual([...new Uint32Array(bufferOf(mesh, 'index').bytes.buffer, 0, 6)], [0, 1, 2, 5, 4, 3]);
  assert.deepEqual([...new Float32Array(bufferOf(mesh, 'position').bytes.buffer, 36, 3)], [0, 1, 2]);
});

test('the lists name the instances, their size, and where each draw begins', () => {
  const { gl } = fakeContext();
  const pool = new DrawPool(gl);
  const set = new PooledSet();
  set.write(Int32Array.of(1, 2), 2, 100, Float32Array.of(0, 1, 0.5));
  pool.add(set, [part(new THREE.MeshStandardMaterial())], 0, 0);
  pool.compose();
  const entries = (pool.root.children[0] as PoolMesh)._indirectTexture.image.data as unknown as Uint32Array;
  assert.deepEqual([...entries.subarray(0, 2)].map(entry => [entry & 0xffffff, entry >>> 24]), [[101, FULL_SIZE], [102, 128]]);
  assert.equal(entries[2], 0);
});

test('an empty set draws nothing', () => {
  const { gl, calls } = fakeContext();
  const pool = new DrawPool(gl);
  pool.add(new PooledSet(), [part(new THREE.MeshStandardMaterial())], 0, 0);
  pool.compose();
  assert.equal(pool.root.children.length, 0);
  assert.equal(calls.length, 0);
});

test('the last user of a page frees its buffers', () => {
  const { gl, buffers } = fakeContext();
  const pool = new DrawPool(gl);
  const parts = [part(new THREE.MeshStandardMaterial())];
  const near = shown(1), far = shown(2);
  pool.add(near, parts, 0, 0);
  pool.add(far, parts, 0, 0);
  assert.equal(buffers.size, 2);
  pool.remove(near, parts, 0);
  assert.equal(buffers.size, 2);
  pool.remove(far, parts, 0);
  assert.equal(buffers.size, 0);
  assert.equal(pool.root.children.length, 0);
});

test('more instances than expected keep the ones that are there', () => {
  const pool = new DrawPool(fakeContext().gl);
  const first = pool.takeSlots(16_000);
  pool.setSlot(first, new THREE.Matrix4().makeTranslation(4, 5, 6).toArray(new Float32Array(16)) as Float32Array, 0, Float32Array.of(7, 8, 9), 0, Float32Array.of(1, 0, 0), 0);
  assert.equal(pool.takeSlots(16_000), 16_000);
  const data = pool.instances.image.data as unknown as Float32Array;
  assert.deepEqual([data[3], data[7], data[11], data[12], data[13], data[14], data[15]], [7, 8, 9, 4, 5, 6, 255]);
});

test('a lost context gets new buffers with the same contents', () => {
  const { gl, extensions } = fakeContext();
  const pool = new DrawPool(gl);
  pool.add(shown(1), [part(new THREE.MeshStandardMaterial(), [1, 2, 0])], 0, 0);
  pool.compose();
  const mesh = pool.root.children[0] as PoolMesh;
  draw(mesh, gl);
  const before = ['index', 'position'].map(name => bufferOf(mesh, name));
  pool.restore();
  ['index', 'position'].forEach((name, i) => {
    assert.notEqual(bufferOf(mesh, name), before[i]);
    assert.deepEqual(bufferOf(mesh, name).bytes, before[i].bytes);
  });
  draw(mesh, gl);
  assert.equal(extensions(), 2);
});

test('a stage draws chosen instances with another material', () => {
  const { gl, calls } = fakeContext();
  const pool = new DrawPool(gl);
  const own = part(new THREE.MeshStandardMaterial());
  pool.add(shown(1, 2, 3), [own], 0, 0);
  pool.compose();
  const stage = new PoolStage(pool);
  const shadow = new THREE.MeshBasicMaterial();
  stage.add(shown(2), [{ geometry: own.geometry, material: shadow }]);
  const meshes = stage.finish();
  assert.deepEqual(meshes.map(mesh => mesh.material), [shadow]);
  draw(meshes[0], gl);
  assert.deepEqual(calls.at(-1), { counts: [3], starts: [0], instances: [1] });
  assert.equal(stage.finish().length, 0);
});

test('a change of one row does not replace an upload of the whole texture', () => {
  const pool = new DrawPool(fakeContext().gl);
  const store = (slot: number): void => { pool.setSlot(slot, new Float32Array(16), 0, new Float32Array(3), 0, new Float32Array(3), 0); pool.sync(); };
  const uploaded = (): number => { const { length } = pool.instances.updateRanges; pool.instances.clearUpdateRanges(); pool.instances.onUpdate!(pool.instances); return length; };
  // Zero ranges stand for the whole texture.
  store(3);
  assert.equal(uploaded(), 0);
  store(3);
  assert.equal(uploaded(), 1);
  // The texture grows, and a single instance changes before the next picture.
  pool.takeSlots(16_000);
  pool.takeSlots(16_000);
  store(3);
  assert.equal(uploaded(), 0);
  // Many changes, then a single one.
  for (let slot = 0; slot < 100 * 256; slot += 256) pool.setSlot(slot, new Float32Array(16), 0, new Float32Array(3), 0, new Float32Array(3), 0);
  pool.sync();
  store(3);
  assert.equal(uploaded(), 0);
});

test('the renderer gets to know a page before another mesh draws with it', () => {
  const { gl } = fakeContext();
  const pool = new DrawPool(gl);
  const [first, second] = [new THREE.MeshStandardMaterial(), new THREE.MeshStandardMaterial()];
  const leaders = (): PoolMesh[] => pool.root.children as PoolMesh[];
  // Another set of vertices needs a page of its own.
  const other = part(second);
  other.geometry.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(6), 2));
  pool.add(shown(1), [part(first)], 0, 0);
  pool.add(shown(2), [other], 0, 0);
  pool.compose();
  assert.deepEqual(leaders().map(({ material }) => material), [first, second]);
  for (const mesh of leaders()) draw(mesh, gl);
  pool.touch();
  pool.compose();
  assert.equal(leaders().length, 1);
  assert.deepEqual(leaders()[0].followers.map(({ material }) => material), [second]);
  // New buffers are unknown again.
  pool.restore();
  assert.deepEqual(leaders().map(({ material }) => material), [first, second]);
});
