import * as THREE from 'three';
import { PoolMesh } from './drawPool.ts';

/** A uniform of a shader, as the renderer keeps it. It remembers what the GPU has. */
interface Uniform { readonly id: string | number; readonly type?: number; readonly cache?: unknown[]; setValue(gl: WebGL2RenderingContext, value: unknown): void }
interface Program { getUniforms(): object }
/** What the renderer knows of a material. The type declarations leave it out. */
interface MaterialState {
  readonly currentProgram?: Program;
  readonly uniforms: Readonly<Record<string, THREE.IUniform>>;
  readonly uniformsList: readonly Uniform[] | null;
  readonly __version?: number;
  readonly lightsStateVersion?: number;
  readonly outputColorSpace?: string;
  readonly toneMapping?: number;
  readonly fog?: unknown;
  readonly envMap?: unknown;
}
interface TextureState { readonly __version?: number; readonly __webglTexture?: WebGLTexture }
interface Properties { get(of: THREE.Material): MaterialState; get(of: THREE.Texture): TextureState }

/** The uniforms that differ between two materials with the same shader. Their textures
 * can change at any time, but the numbers stay as they were made. */
interface Plan {
  readonly list: readonly Uniform[];
  readonly map: unknown;
  readonly normalMap: unknown;
  readonly values: { readonly uniform: Uniform; readonly from: THREE.IUniform }[];
  readonly textures: { readonly uniform: Uniform; readonly from: THREE.IUniform }[];
  readonly number: number;
  /** Number of the plan that was set before this one last, and the values that differ from it. The
   * order of the draws hardly changes from picture to picture. */
  before: number;
  different: Plan['values'];
}

/** Set by the first draw of a shader, and equal for all of its materials. */
const COMMON = new Set([...Object.keys(THREE.UniformsLib.lights), ...Object.keys(THREE.UniformsLib.fog), 'envMap', 'envMapIntensity', 'envMapRotation', 'dfgLUT', 'ltc_1', 'ltc_2']);

const _found: (WebGLTexture | null)[] = [];

/** Type of a uniform that is one flat texture. */
const SAMPLER = 0x8b5e;

const mapsOf = (material: THREE.Material): { map?: unknown; normalMap?: unknown } => material as { map?: unknown; normalMap?: unknown };

/** Draws the meshes of a pool one after another with little work in between. The
 * renderer checks and sets everything again for each material, up to a hundred values.
 * Most materials of a pool share a few shaders, and between two of them only their own
 * colours and textures differ. */
class PoolRuns {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly direct: THREE.WebGLRenderer['renderBufferDirect'];
  private count = 0;
  private readonly plans = new WeakMap<THREE.Material, Plan>();
  /** The vertex array for each shader and page of vertices. */
  private readonly arrays = new WeakMap<Program, WeakMap<THREE.BufferGeometry, WebGLVertexArrayObject>>();

  /** The pool mesh that the renderer drew itself last. Undefined when it drew
   * something else since. */
  private leader?: PoolMesh;
  private leaderState?: MaterialState;
  private leaderArray: WebGLVertexArrayObject | null = null;
  private camera?: THREE.Camera;
  private frame = -1;
  /** What the GPU has now. The renderer does not know it. */
  private material?: THREE.Material;
  private current?: Plan;
  private array: WebGLVertexArrayObject | null = null;

  constructor(renderer: THREE.WebGLRenderer) {
    this.renderer = renderer;
    this.direct = renderer.renderBufferDirect.bind(renderer);
    renderer.renderBufferDirect = this.draw;
  }

  private readonly draw: THREE.WebGLRenderer['renderBufferDirect'] = (camera, scene, geometry, material, object, group) => {
    const pooled = object instanceof PoolMesh;
    if (pooled && this.follow(camera, geometry, material, object)) return;
    this.giveBack(material);
    this.leader = undefined;
    this.direct(camera, scene, geometry, material, object, group);
    if (pooled) this.lead(camera, geometry, material, object);
  };

  /** Remember what the renderer has set for this mesh. */
  private lead(camera: THREE.Camera, geometry: THREE.BufferGeometry, material: THREE.Material, object: PoolMesh): void {
    const { renderer } = this;
    const gl = renderer.getContext() as WebGL2RenderingContext;
    const state = (renderer.properties as Properties).get(material);
    const program = state.currentProgram;
    // The uniforms of the material are up to date only now.
    const plan = program && this.planOf(material, state);
    if (!plan) return;
    let arrays = this.arrays.get(program);
    if (!arrays) this.arrays.set(program, arrays = new WeakMap());
    let array = arrays.get(geometry);
    if (!array) arrays.set(geometry, array = gl.getParameter(gl.VERTEX_ARRAY_BINDING) as WebGLVertexArrayObject);
    this.leader = object;
    this.leaderState = state;
    this.leaderArray = this.array = array;
    this.camera = camera;
    this.frame = renderer.info.render.frame;
    this.material = material;
    this.current = plan;
  }

  /** Set up a mesh whose shader is in use. Returns false when the renderer has to do it. */
  private follow(camera: THREE.Camera, geometry: THREE.BufferGeometry, material: THREE.Material, object: PoolMesh): boolean {
    const { renderer, leader, leaderState } = this;
    if (!leader || !leaderState || camera !== this.camera || renderer.info.render.frame !== this.frame) return false;
    if (object._matricesTexture !== leader._matricesTexture || object._indirectTexture !== leader._indirectTexture || object.receiveShadow !== leader.receiveShadow) return false;
    const properties = renderer.properties as Properties;
    const state = properties.get(material);
    const program = leaderState.currentProgram!;
    if (state.currentProgram !== program || state.__version !== material.version || state.lightsStateVersion !== leaderState.lightsStateVersion ||
      state.outputColorSpace !== leaderState.outputColorSpace || state.toneMapping !== leaderState.toneMapping || state.fog !== leaderState.fog || state.envMap !== leaderState.envMap) return false;
    const array = this.arrays.get(program)?.get(geometry);
    if (!array) return false;
    if (material !== this.material) {
      const plan = this.plans.get(material), { map, normalMap } = mapsOf(material);
      // The renderer has to copy new maps, and another number of uniforms would give
      // the textures other places.
      if (!plan || plan.list !== state.uniformsList || plan.list.length !== leaderState.uniformsList?.length || plan.map !== map || plan.normalMap !== normalMap) return false;
      if (plan.values.length !== this.current!.values.length || plan.textures.length !== this.current!.textures.length || !this.apply(plan, this.current!)) return false;
      this.material = material;
      this.current = plan;
    }
    const gl = renderer.getContext() as WebGL2RenderingContext;
    if (array !== this.array) gl.bindVertexArray(this.array = array);
    renderer.state.setMaterial(material, false, 0);
    return true;
  }

  /** Give the renderer the state that it knows, before it draws something itself. */
  private giveBack(next: THREE.Material): void {
    const { leader, renderer } = this;
    // The renderer starts each picture without a state.
    if (!leader || renderer.info.render.frame !== this.frame) return;
    if (this.array !== this.leaderArray) (renderer.getContext() as WebGL2RenderingContext).bindVertexArray(this.array = this.leaderArray);
    // It would take the uniforms of its last material for set.
    if (next !== leader.material || this.material === next) return;
    this.apply(this.plans.get(next)!, this.current!);
  }

  /** Note the uniforms of a material. Undefined when one of them needs the renderer. */
  private planOf(material: THREE.Material, state: MaterialState): Plan | undefined {
    const list = state.uniformsList;
    if (!list) return undefined;
    const { map, normalMap } = mapsOf(material);
    const known = this.plans.get(material);
    if (known?.list === list && known.map === map && known.normalMap === normalMap) return known;
    this.plans.delete(material);
    const plan: Plan = { number: ++this.count, before: 0, list, map, normalMap, values: [], textures: [], different: [] };
    for (const uniform of list) {
      if (COMMON.has(String(uniform.id))) continue;
      const from = state.uniforms[uniform.id], value: unknown = from.value;
      if (uniform.type === SAMPLER) plan.textures.push({ uniform, from });
      else if (!uniform.cache || value === null || value instanceof THREE.Texture || (Array.isArray(value) && value[0] instanceof THREE.Texture)) return undefined;
      else plan.values.push({ uniform, from });
    }
    this.plans.set(material, plan);
    return plan;
  }

  /** Set the uniforms of a material. `before` has set the same ones last. Returns false
   * when a texture has to load first. */
  private apply(plan: Plan, before: Plan): boolean {
    const { renderer } = this;
    const properties = renderer.properties as Properties;
    const gl = renderer.getContext() as WebGL2RenderingContext;
    const { textures } = plan;
    for (let i = 0; i < textures.length; i++) {
      const texture = textures[i].from.value as THREE.Texture | null;
      if (texture === before.textures[i].from.value) { _found[i] = null; continue; }
      const state = texture && properties.get(texture);
      if (!state?.__webglTexture || state.__version !== texture!.version) return false;
      _found[i] = state.__webglTexture;
    }
    for (let i = 0; i < textures.length; i++) {
      const found = _found[i];
      if (found) renderer.state.bindTexture(gl.TEXTURE_2D, found, gl.TEXTURE0 + (textures[i].uniform.cache![0] as number));
    }
    if (plan.before !== before.number) {
      plan.before = before.number;
      plan.different = plan.values.filter(({ from }, i) => !same(from.value, before.values[i].from.value));
    }
    for (const { uniform, from } of plan.different) uniform.setValue(gl, from.value);
    return true;
  }
}

function same(a: unknown, b: unknown): boolean {
  if (typeof a !== 'object' || a === null) return a === b;
  if ('elements' in a) return arraysEqual(a.elements as ArrayLike<number>, (b as THREE.Matrix4).elements);
  return 'equals' in a && (a as THREE.Vector4).equals(b as THREE.Vector4);
}

function arraysEqual(a: ArrayLike<number>, b: ArrayLike<number>): boolean {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** Draw the meshes of pools quickly from now on. */
export function drawPoolRuns(renderer: THREE.WebGLRenderer): void { new PoolRuns(renderer); }
