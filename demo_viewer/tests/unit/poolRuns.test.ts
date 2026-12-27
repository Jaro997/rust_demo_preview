import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { PoolMesh } from '../../src/scene/drawPool.ts';
import { drawPoolRuns } from '../../src/scene/poolRuns.ts';

const SAMPLER = 0x8b5e;
type Look = THREE.MeshStandardMaterial & { program: number; id: number };
interface Program { readonly gpu: Map<string, unknown>; readonly list: object[]; getUniforms(): object }

/** A renderer that skips the same work as the real one, and a GPU that remembers. */
class Fake {
  readonly info = { render: { frame: 0 } };
  readonly units = new Map<number, unknown>();
  array: unknown = null;
  drawn = 0;
  private known: unknown = null;
  private program?: Program;
  private material = -1;
  private readonly programs = [0, 1].map(() => this.makeProgram());
  private readonly states = new WeakMap<object, Record<string, unknown>>();
  private readonly arrays = new Map<string, object>();
  readonly gl = {
    TEXTURE_2D: 0, TEXTURE0: 100, VERTEX_ARRAY_BINDING: 1,
    getParameter: () => this.array,
    bindVertexArray: (array: unknown) => { this.array = array; },
  };
  readonly state = { bindTexture: (_: number, texture: unknown, unit: number) => { this.units.set(unit - 100, texture); }, setMaterial: () => undefined };
  readonly properties = {
    get: (of: object): Record<string, unknown> => {
      let state = this.states.get(of);
      if (!state) this.states.set(of, state = {});
      return state;
    },
  };

  private makeProgram(): Program {
    const gpu = new Map<string, unknown>();
    const uniform = (id: string): object => ({ id, type: 1, cache: [], setValue: (_: unknown, value: unknown) => { gpu.set(id, value instanceof THREE.Vector4 ? value.toArray().join() : value); } });
    const sampler = (id: string, unit: number): object => ({ id, type: SAMPLER, cache: [unit] });
    return { gpu, list: [uniform('strength'), uniform('paint'), sampler('map', 2), sampler('extra', 3)], getUniforms: () => ({ map: {} }) };
  }

  getContext(): unknown { return this.gl; }

  bindTexture(texture: THREE.Texture, unit: number): void {
    const state = this.properties.get(texture);
    state.__version = texture.version;
    state.__webglTexture ??= { of: texture };
    this.units.set(unit, state.__webglTexture);
  }

  /** The start of a picture. */
  begin(): void { this.info.render.frame++; this.material = -1; this.known = this.array = null; }

  renderBufferDirect = (_camera: unknown, _scene: unknown, geometry: THREE.BufferGeometry, material: Look): void => {
    const program = this.programs[material.program], state = this.properties.get(material);
    state.currentProgram = program;
    state.uniforms ??= { ...material.userData.uniforms as object, map: { value: null } };
    state.uniformsList ??= [...program.list];
    state.__version = material.version;
    if (this.program !== program || this.material !== material.id) {
      const uniforms = state.uniforms as Record<string, THREE.IUniform>;
      uniforms.map.value = material.map;
      for (const one of program.list as { id: string; type: number; cache: number[]; setValue(gl: unknown, value: unknown): void }[]) {
        if (one.type === SAMPLER) this.bindTexture(uniforms[one.id].value as THREE.Texture, one.cache[0]);
        else one.setValue(null, uniforms[one.id].value);
      }
    }
    this.program = program;
    this.material = material.id;
    const key = `${geometry.id} ${material.program}`;
    if (!this.arrays.has(key)) this.arrays.set(key, { key });
    if (this.known !== this.arrays.get(key)) this.array = this.known = this.arrays.get(key);
    this.drawn++;
  };

  /** What a draw would show now. */
  shows({ program }: Look): unknown[] {
    const { gpu } = this.programs[program];
    return [gpu.get('strength'), gpu.get('paint'), ...[2, 3].map(unit => (this.units.get(unit) as { of: THREE.Texture }).of), (this.array as { key: string }).key];
  }
}

const picture = (): THREE.Texture => { const texture = new THREE.Texture(); texture.version = 1; return texture; };

test('every mesh of a run draws with its own values, textures, and vertices', () => {
  let seed = 11;
  const random = (count: number): number => (seed = Math.imul(seed, 48_271) >>> 0) % count;
  const pictures = Array.from({ length: 5 }, picture);
  const looks = Array.from({ length: 9 }, (_, i) => {
    const look = new THREE.MeshStandardMaterial({ map: pictures[i % 5] }) as Look;
    look.program = Number(i > 5);
    look.userData.uniforms = { strength: { value: i % 3 }, paint: { value: new THREE.Vector4(i % 2, 0, 0, 1) }, extra: { value: pictures[i % 2] } };
    return look;
  });
  const geometries = [new THREE.BufferGeometry(), new THREE.BufferGeometry()];
  const texture = new THREE.DataTexture();
  const fake = new Fake(), renderer = fake as unknown as THREE.WebGLRenderer;
  drawPoolRuns(renderer);
  const camera = new THREE.Camera(), scene = new THREE.Scene();
  let draws = 0;
  for (let frame = 0; frame < 200; frame++) {
    fake.begin();
    for (let i = 0; i < 12; i++) {
      const look = looks[random(9)], geometry = geometries[random(2)];
      // Textures arrive at any time.
      if (random(20) === 0) look.map = pictures[random(5)];
      if (random(20) === 0) (look.userData.uniforms as Record<string, THREE.IUniform>).extra.value = random(2) ? picture() : pictures[random(5)];
      const mesh = random(6) ? new PoolMesh(geometry, look, texture, texture) : new THREE.Mesh(geometry, look);
      renderer.renderBufferDirect(camera, scene, geometry, look, mesh, null as unknown as THREE.GeometryGroup);
      draws++;
      const { strength, paint, extra } = look.userData.uniforms as Record<string, THREE.IUniform>;
      const expected = [strength.value, (paint.value as THREE.Vector4).toArray().join(), look.map, extra.value, `${geometry.id} ${look.program}`];
      assert.ok(fake.shows(look).every((value, k) => value === expected[k]), `picture ${frame}, mesh ${i}`);
    }
  }
  assert.ok(fake.drawn < draws * 0.75, `the renderer set up ${fake.drawn} of ${draws} meshes`);
});
