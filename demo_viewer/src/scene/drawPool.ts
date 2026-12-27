import * as THREE from 'three';
import { compareSurfaces, sameShader } from './drawOrder.ts';
import type { ModelPart } from './modelParts.ts';
import { Sight, type Watcher } from './sight.ts';

/** Matrices in one row of the instance texture. */
export const ROW_SLOTS = 256;
/** Entries in one row of the list texture. */
const ROW_ENTRIES = 4096;
const FIRST_SLOTS = 16_384, FIRST_ENTRIES = 32_768;
/** Changed rows that go to the GPU one by one. More of them go as one whole. */
const MAX_ROWS = 64;
/** Vertices of the first page of each vertex layout, and of the largest one. Any change
 * makes the graphics driver copy the whole buffer, so larger pages would cost pauses. */
const FIRST_PAGE = 65_536, LARGEST_PAGE = 262_144;
/** A page takes new materials until this share of it is full. */
const SETTLE_SHARE = 0.6;
/** A page has this many indices for each vertex. The reduced meshes are part of them. */
const INDEX_SHARE = 5;
/** An entry of a list: the slot of the instance, and its size in the highest bits. */
const SIZE_SHIFT = 24;
export const FULL_SIZE = 255;

const CHUNK = /* glsl */`
#ifdef USE_BATCHING
  uniform highp sampler2D batchingTexture;
  uniform highp usampler2D batchingIdTexture;
  uniform int poolBase;
  mat4 poolPlace;
  vec3 poolColor;
  int poolSlot;
  uint poolEntry( const in int i ) {
    return texelFetch( batchingIdTexture, ivec2( ( i >> 2 ) % ${ROW_ENTRIES / 4}, i / ${ROW_ENTRIES} ), 0 )[ i & 3 ];
  }
  // The lists of the draws come first, then one start for each draw.
  void poolFetch() {
    uint entry = poolEntry( int( poolEntry( poolBase + gl_DrawID ) ) + gl_InstanceID );
    int slot = poolSlot = int( entry & 0xffffffu );
    float size = float( entry >> ${SIZE_SHIFT} ) / ${FULL_SIZE}.0;
    ivec2 at = ivec2( ( slot % ${ROW_SLOTS} ) * 4, slot / ${ROW_SLOTS} );
    vec4 x = texelFetch( batchingTexture, at, 0 );
    vec4 y = texelFetch( batchingTexture, at + ivec2( 1, 0 ), 0 );
    vec4 z = texelFetch( batchingTexture, at + ivec2( 2, 0 ), 0 );
    vec4 place = texelFetch( batchingTexture, at + ivec2( 3, 0 ), 0 );
    // The last row of a matrix holds the middle of the instance and its colour.
    vec3 middle = vec3( x.w, y.w, z.w );
    poolPlace = mat4( vec4( x.xyz * size, 0.0 ), vec4( y.xyz * size, 0.0 ), vec4( z.xyz * size, 0.0 ), vec4( middle + ( place.xyz - middle ) * size, 1.0 ) );
    int color = int( place.w );
    poolColor = vec3( color & 255, ( color >> 8 ) & 255, color >> 16 ) / 255.0;
    poolColor *= poolColor;
  }
#endif
`;

/** The shaders of the renderer read the instances of a pool in place of those of its
 * own `BatchedMesh`, which this program does not use. */
function installChunks(): void {
  const chunks = THREE.ShaderChunk as Record<string, string>;
  chunks.batching_pars_vertex = CHUNK;
  chunks.batching_vertex = '#ifdef USE_BATCHING\n  mat4 batchingMatrix = poolPlace;\n#endif\n';
  chunks.color_vertex = chunks.color_vertex.replace('vColor *= getBatchingColor( getIndirectIndex( gl_DrawID ) );', 'poolFetch();\n  vColor.rgb *= poolColor;');
}
installChunks();

/** Free parts of a fixed space. */
export class Space {
  private readonly free: { start: number; count: number }[];

  constructor(count: number) { this.free = [{ start: 0, count }]; }

  /** The start of a part with this size, or -1 without room. */
  take(count: number): number {
    const at = this.free.findIndex(part => part.count >= count);
    if (at < 0) return -1;
    const part = this.free[at];
    const { start } = part;
    part.start += count;
    part.count -= count;
    if (part.count === 0) this.free.splice(at, 1);
    return start;
  }

  give(start: number, count: number): void {
    if (count === 0) return;
    let at = this.free.findIndex(part => part.start > start);
    if (at < 0) at = this.free.length;
    this.free.splice(at, 0, { start, count });
    for (const left of [at, at - 1]) {
      const a = this.free[left] as { start: number; count: number } | undefined, b = this.free[left + 1] as { start: number; count: number } | undefined;
      if (!a || !b || a.start + a.count !== b.start) continue;
      a.count += b.count;
      this.free.splice(left + 1, 1);
    }
  }

  /** More space at the end. */
  extend(from: number, count: number): void { this.give(from, count); }
}

/** One set of vertex buffers that many models share. The buffers only live on the GPU:
 * the library keeps the models, and a copy of everything would double the memory. */
export class Page {
  readonly geometry = new THREE.BufferGeometry();
  /** Parts that came with each material. It only guides where the next ones go. */
  readonly materials = new WeakMap<THREE.Material, number>();
  private readonly gl: WebGL2RenderingContext;
  private readonly size: number;
  private used = 0;
  private readonly vertices: Space;
  private readonly indices: Space;

  constructor(gl: WebGL2RenderingContext, like: THREE.BufferGeometry, vertices: number, indices: number) {
    this.gl = gl;
    this.size = vertices;
    this.vertices = new Space(vertices);
    this.indices = new Space(indices);
    const buffer = (type: number, itemSize: number, elementSize: number, count: number, normalized: boolean): THREE.BufferAttribute =>
      new THREE.GLBufferAttribute(this.allocate(type === gl.UNSIGNED_INT, itemSize * elementSize * count), type, itemSize, elementSize as 1 | 2 | 4, count, normalized) as unknown as THREE.BufferAttribute;
    for (const [name, { array, itemSize, normalized }] of Object.entries(like.attributes)) {
      this.geometry.setAttribute(name, buffer(elementType(gl, array), itemSize, array.BYTES_PER_ELEMENT, vertices, normalized));
    }
    this.geometry.setIndex(buffer(gl.UNSIGNED_INT, 1, 4, indices, false));
  }

  /** Room on the GPU. A size alone uploads nothing. */
  private allocate(index: boolean, bytes: number): WebGLBuffer {
    const { gl } = this;
    const buffer = gl.createBuffer();
    this.bind(index, buffer, target => { gl.bufferData(target, bytes, gl.STATIC_DRAW); });
    return buffer;
  }

  /** Work on a buffer. The one of the indices belongs to the vertex array that is bound,
   * and the renderer has to find its own again. */
  private bind(index: boolean, buffer: WebGLBuffer, work: (target: number) => void): void {
    const { gl } = this;
    if (!index) {
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      work(gl.ARRAY_BUFFER);
      return;
    }
    const before = gl.getParameter(gl.VERTEX_ARRAY_BINDING) as WebGLVertexArrayObject | null;
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buffer);
    work(gl.ELEMENT_ARRAY_BUFFER);
    gl.bindVertexArray(before);
  }

  /** Make the buffers again after the browser lost them. */
  restore(): void {
    drawn.delete(this.geometry);
    for (const attribute of [...Object.values(this.geometry.attributes), this.geometry.index] as unknown as THREE.GLBufferAttribute[]) {
      attribute.setBuffer(this.allocate(attribute.type === this.gl.UNSIGNED_INT, attribute.itemSize * attribute.elementSize * attribute.count));
      attribute.needsUpdate = true;
    }
  }

  /** The renderer only knows buffers that it has drawn, so the page frees its own. */
  dispose(): void {
    this.geometry.dispose();
    for (const attribute of [...Object.values(this.geometry.attributes), this.geometry.index]) this.gl.deleteBuffer((attribute as unknown as THREE.GLBufferAttribute).buffer);
  }

  /** Used share of the vertices. */
  get filled(): number { return this.used / this.size; }

  /** Copy a model into the page. Undefined without room. */
  add(source: THREE.BufferGeometry): { vertex: number; index: number } | undefined {
    const count = source.getAttribute('position').count;
    const place = this.take(count, source.index?.count ?? count);
    if (place) this.write(source, place.vertex, place.index);
    return place;
  }

  /** Keep room for a model that follows with `write`. Undefined without enough in one piece. */
  take(count: number, corners: number): { vertex: number; index: number } | undefined {
    const vertex = this.vertices.take(count);
    if (vertex < 0) return undefined;
    const index = this.indices.take(corners);
    if (index < 0) { this.vertices.give(vertex, count); return undefined; }
    this.used += count;
    return { vertex, index };
  }

  write(source: THREE.BufferGeometry, vertex: number, index: number): void {
    const { gl } = this;
    for (const [name, from] of Object.entries(source.attributes)) {
      const { buffer } = this.geometry.getAttribute(name) as unknown as THREE.GLBufferAttribute;
      this.bind(false, buffer, target => { gl.bufferSubData(target, vertex * from.itemSize * from.array.BYTES_PER_ELEMENT, from.array); });
    }
    const own = source.index?.array;
    const corners = new Uint32Array(source.index?.count ?? source.getAttribute('position').count);
    for (let i = 0; i < corners.length; i++) corners[i] = vertex + (own ? own[i] : i);
    this.bind(true, (this.geometry.index as unknown as THREE.GLBufferAttribute).buffer, target => { gl.bufferSubData(target, index * 4, corners); });
  }

  remove(source: THREE.BufferGeometry, { vertex, index }: { vertex: number; index: number }): void {
    const { count } = source.getAttribute('position');
    this.give({ vertex, index }, count, source.index?.count ?? count);
  }

  /** Give back what `take` has kept. */
  give({ vertex, index }: { vertex: number; index: number }, count: number, corners: number): void {
    this.used -= count;
    this.vertices.give(vertex, count);
    this.indices.give(index, corners);
  }
}

function elementType(gl: WebGL2RenderingContext, array: ArrayLike<number>): number {
  if (array instanceof Float32Array) return gl.FLOAT;
  if (array instanceof Int16Array) return gl.SHORT;
  if (array instanceof Uint8Array) return gl.UNSIGNED_BYTE;
  if (array instanceof Int8Array) return gl.BYTE;
  if (array instanceof Uint16Array) return gl.UNSIGNED_SHORT;
  throw new Error(`The pool cannot hold a ${array.constructor.name}`);
}

/** Where the vertices of one model part are. Its detail levels share them. */
interface Place { readonly source: THREE.BufferGeometry; readonly page: Page; readonly vertex: number; readonly index: number; users: number }

/** Draws of one model part, as long as its set has instances. */
interface Draw { readonly set: PooledSet; readonly start: number; readonly count: number; readonly order: number }

interface MultiDraw {
  multiDrawElementsInstancedWEBGL(mode: number, counts: Int32Array, countsOffset: number, type: number, starts: Int32Array, startsOffset: number, instances: Int32Array, instancesOffset: number, draws: number): void;
}
/** The part of the renderer that the type declarations leave out. */
type Properties = { get(material: THREE.Material): { currentProgram: { getUniforms(): { map: Record<string, { addr: WebGLUniformLocation } | undefined> } } } };

const SOLID = new THREE.Material();
const NOTHING = new Int32Array(0);
const extensions = new WeakMap<WebGL2RenderingContext, MultiDraw>();

function multiDraw(gl: WebGL2RenderingContext): MultiDraw {
  let found = extensions.get(gl);
  if (!found) extensions.set(gl, found = gl.getExtension('WEBGL_multi_draw') as MultiDraw);
  return found;
}

/** The pages whose buffers the renderer knows, because it has drawn a mesh with them. */
const drawn = new WeakSet<THREE.BufferGeometry>();

/** The lens that draws the pools for a camera without what is nearer than a plane, and
 * the share of the depths that it then takes. */
interface Cut { readonly metres: number; readonly lens: Float32Array; readonly share: number }
const cuts = new WeakMap<THREE.Camera, Cut>();

/** Move the near plane of a lens with reversed depth. Its depths grow by the returned
 * factor. */
export function moveNear({ elements }: THREE.Matrix4, { near, far }: THREE.PerspectiveCamera, metres: number): number {
  const factor = metres * (far - near) / (near * (far - metres));
  elements[10] *= factor;
  elements[14] *= factor;
  return factor;
}

/** Cut off what the pools draw nearer to a camera than this. Everything else, such as the
 * ground, players, and smoke, stays whole. True when that changes the picture. */
export function cutPool(camera: THREE.PerspectiveCamera, metres: number): boolean {
  const before = cuts.get(camera), wanted = camera.reversedDepth ? metres : 0;
  if (wanted <= camera.near) return cuts.delete(camera);
  const lens = camera.projectionMatrix.clone(), share = 1 / moveNear(lens, camera, wanted);
  cuts.set(camera, { metres: wanted, lens: new Float32Array(lens.elements), share });
  return before?.metres !== wanted;
}

/** Everything on the screen with one material and one page of vertices. The renderer
 * takes it for a `BatchedMesh` without draws, so it only sets the material up. */
export class PoolMesh extends THREE.Mesh<THREE.BufferGeometry> {
  readonly isBatchedMesh = true;
  readonly _multiDrawStarts = NOTHING;
  readonly _multiDrawCounts = NOTHING;
  readonly _multiDrawCount = 0;
  _matricesTexture: THREE.DataTexture;
  _indirectTexture: THREE.DataTexture;
  /** Anything but null tells the shader to ask for colours. */
  readonly _colorsTexture = true;
  /** The renderer sorts by this, and computes one when it is missing. */
  readonly boundingSphere = new THREE.Sphere();
  readonly draws: Draw[] = [];
  /** The meshes that draw right after this one, with the same shader. The renderer does
   * not know them: what it does for each object costs more than their draws. */
  followers: readonly PoolMesh[] = [];
  private starts = new Int32Array(16);
  private counts = new Int32Array(16);
  private instances = new Int32Array(16);
  private used = 0;
  /** First entry of the starts in the list texture. */
  private base = 0;

  constructor(geometry: THREE.BufferGeometry, material: THREE.Material, matrices: THREE.DataTexture, lists: THREE.DataTexture) {
    super(geometry, material);
    this._matricesTexture = matrices;
    this._indirectTexture = lists;
    this.frustumCulled = false;
    this.receiveShadow = true;
    this.matrixAutoUpdate = this.matrixWorldAutoUpdate = false;
    this.visible = false;
  }

  /** Collect the draws of this frame. Returns the next free entry. */
  collect(entries: Uint32Array, base: number): number {
    const { draws } = this;
    if (this.starts.length < draws.length) {
      this.starts = new Int32Array(draws.length * 2);
      this.counts = new Int32Array(draws.length * 2);
      this.instances = new Int32Array(draws.length * 2);
    }
    let used = 0;
    for (const { set, start, count } of draws) {
      if (set.count === 0) continue;
      this.starts[used] = start * 4;
      this.counts[used] = count;
      this.instances[used] = set.count;
      entries[base + used++] = set.base;
    }
    this.base = base;
    this.used = used;
    this.visible = used > 0;
    return base + used;
  }

  override onAfterRender = (renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, _geometry: THREE.BufferGeometry, material: THREE.Material): void => {
    drawn.add(this.geometry);
    const cut = cuts.get(camera);
    this.draw(renderer, material, camera, cut);
    for (const next of this.followers) {
      const own = next.material as THREE.Material;
      if (!own.visible) continue;
      // They all stand at the origin.
      next.modelViewMatrix.copy(this.modelViewMatrix);
      next.normalMatrix.copy(this.normalMatrix);
      renderer.renderBufferDirect(camera, scene, next.geometry, own, next, null as unknown as THREE.GeometryGroup);
      next.draw(renderer, own, camera, cut);
    }
  };

  private draw(renderer: THREE.WebGLRenderer, material: THREE.Material, camera: THREE.Camera, cut?: Cut): void {
    if (!this.used) return;
    const gl = renderer.getContext() as WebGL2RenderingContext;
    const { poolBase: base, projectionMatrix: lens } = (renderer.properties as Properties).get(material).currentProgram.getUniforms().map;
    if (!base) return;
    gl.uniform1i(base.addr, this.base);
    if (cut && lens) {
      // Its depths are larger by one factor, so the range brings them back to those of the others.
      gl.uniformMatrix4fv(lens.addr, false, cut.lens);
      gl.depthRange(0, cut.share);
    }
    multiDraw(gl).multiDrawElementsInstancedWEBGL(gl.TRIANGLES, this.counts, 0, gl.UNSIGNED_INT, this.starts, 0, this.instances, 0, this.used);
    if (cut && lens) {
      gl.uniformMatrix4fv(lens.addr, false, camera.projectionMatrix.elements);
      gl.depthRange(0, 1);
    }
    const { render } = renderer.info;
    render.calls++;
    for (let i = 0; i < this.used; i++) render.triangles += this.counts[i] / 3 * this.instances[i];
  }
}

/** What an instance does to the view of others: nobody asks whether it can be seen, it
 * can hide behind others, or it can hide them as well. */
export const PART = { always: 0, behind: 1, cover: 2 } as const;

/** Whether nobody can look through the surfaces of a material. */
export function isSolid({ visible, side, transparent, alphaTest, alphaToCoverage, depthWrite, polygonOffset, userData }: THREE.Material): boolean {
  return visible && side !== THREE.BackSide && !transparent && alphaTest === 0 && !alphaToCoverage && depthWrite && !polygonOffset && userData.alpha === undefined;
}

/** The visible instances of a model at one detail level. */
export class PooledSet {
  count = 0;
  entries = new Uint32Array(8);
  /** First entry in the list texture. */
  base = 0;

  /** Take the listed slots of a model whose instances begin at `first`. */
  write(slots: Int32Array, count: number, first: number, shares?: Float32Array): void {
    if (this.entries.length < count) this.entries = new Uint32Array(count * 2);
    for (let i = 0; i < count; i++) {
      const slot = slots[i];
      const share = shares ? shares[slot] : 1;
      const size = share === 1 ? FULL_SIZE : Math.max(1, Math.round(share * FULL_SIZE));
      this.entries[i] = (first + slot | size << SIZE_SHIFT) >>> 0;
    }
    this.count = count;
  }
}

/** Textures whose next upload must be the whole one: new ones, and those with many
 * changes. Rows that change before that upload must not take its place. */
const whole = new WeakSet<THREE.Texture>();

function dataTexture(data: Float32Array<ArrayBuffer> | Uint32Array<ArrayBuffer>, width: number): THREE.DataTexture {
  const float = data instanceof Float32Array;
  const texture = new THREE.DataTexture(data, width, data.length / 4 / width, float ? THREE.RGBAFormat : THREE.RGBAIntegerFormat, float ? THREE.FloatType : THREE.UnsignedIntType);
  whole.add(texture);
  texture.onUpdate = () => { whole.delete(texture); };
  texture.needsUpdate = true;
  return texture;
}

/** Entries that the shader reads: lists of instances, and where they begin. */
class ListTexture {
  private entries = new Uint32Array(FIRST_ENTRIES);
  texture = dataTexture(this.entries, ROW_ENTRIES / 4);

  /** Take the lists of these sets, and prepare the draws of these meshes. */
  fill(sets: Iterable<PooledSet>, meshes: readonly PoolMesh[]): void {
    let need = 0;
    for (const { count } of sets) need += count;
    for (const { draws } of meshes) need += draws.length;
    if (need > this.entries.length) {
      this.entries = new Uint32Array(ROW_ENTRIES * 2 ** Math.ceil(Math.log2(need / ROW_ENTRIES)));
      this.texture.dispose();
      this.texture = dataTexture(this.entries, ROW_ENTRIES / 4);
    }
    let next = 0;
    for (const set of sets) {
      if (set.count === 0) continue;
      set.base = next;
      this.entries.set(set.entries.subarray(0, set.count), next);
      next += set.count;
    }
    for (const mesh of meshes) next = mesh.collect(this.entries, next);
    for (const mesh of meshes) mesh._indirectTexture = this.texture;
    update(this.texture, Array.from({ length: Math.ceil(next / ROW_ENTRIES) }, (_, row) => row), ROW_ENTRIES);
  }
}

/** A part of a model that draws with a material of its own, for one picture. */
export interface StagePart { readonly geometry: THREE.BufferGeometry; readonly material: THREE.Material }

/** Draws chosen instances of a pool with other materials, for example into a shadow map. */
export class PoolStage {
  private readonly pool: DrawPool;
  private readonly lists = new ListTexture();
  private readonly meshes = new Map<string, PoolMesh>();
  private readonly sets = new Set<PooledSet>();

  constructor(pool: DrawPool) { this.pool = pool; }

  /** Draw these parts for each instance in the set. */
  add(set: PooledSet, parts: readonly StagePart[]): void {
    if (set.count === 0) return;
    this.sets.add(set);
    for (const { geometry, material } of parts) {
      const place = this.pool.find(geometry);
      if (!place) continue;
      const key = `${material.uuid} ${place.geometry.uuid}`;
      let mesh = this.meshes.get(key);
      if (!mesh) this.meshes.set(key, mesh = this.pool.sample(place.geometry, material));
      mesh.draws.push({ set, start: place.start, count: place.count, order: 0 });
    }
  }

  /** The meshes that draw what `add` took since the last call. */
  finish(): PoolMesh[] {
    const { meshes, sets } = this;
    for (const [key, mesh] of meshes) if (!mesh.draws.length) meshes.delete(key);
    const used = [...meshes.values()];
    if (!used.length) return used;
    this.pool.sync();
    this.lists.fill(sets, used);
    for (const mesh of used) {
      mesh._matricesTexture = this.pool.instances;
      mesh.draws.length = 0;
    }
    sets.clear();
    return used;
  }

  dispose(): void { this.lists.texture.dispose(); this.meshes.clear(); }
}

/** Draws the instances of many models with one call for each material. The vertices of
 * all models lie in a few large buffers, and their matrices in one texture. A picture
 * of a base with a monument has thousands of parts, but only a few hundred materials. */
export class DrawPool {
  readonly root = new THREE.Group();
  private readonly gl: WebGL2RenderingContext;
  private readonly pages = new Map<string, Page[]>();
  private readonly places = new Map<object, Place>();
  private readonly meshes = new Map<string, PoolMesh>();
  /** The same meshes in the order in which they draw. Undefined after one came or went. */
  private order?: PoolMesh[];
  private slots = new Space(FIRST_SLOTS);
  private slotCount = FIRST_SLOTS;
  matrices = new Float32Array(FIRST_SLOTS * 16);
  private matrixTexture = dataTexture(this.matrices, ROW_SLOTS * 4);
  private readonly lists = new ListTexture();
  private readonly sets = new Set<PooledSet>();
  /** Everything solid, with one mesh for each page. */
  private readonly solids = new Map<THREE.BufferGeometry, PoolMesh>();
  /** Which instances nobody can see. */
  readonly sight = new Sight(FIRST_SLOTS);
  /** Half of the box of each instance in the space of its model, and its `PART`. */
  private boxData = new Float32Array(FIRST_SLOTS * 4);
  private boxTexture = dataTexture(this.boxData, ROW_SLOTS);
  radii = new Float32Array(FIRST_SLOTS);
  /** No slot from here on was ever in use. */
  usedSlots = 0;
  /** Grows whenever the drawn instances may have changed. */
  revision = 0;
  /** Rows of the instance texture that changed. */
  private readonly rows = new Set<number>();
  private dirty = false;

  constructor(gl: WebGL2RenderingContext) { this.gl = gl; }

  /** Fill the buffers and textures again after the browser lost them. */
  restore(): void {
    // An extension does not outlive the context that it came from.
    extensions.delete(this.gl);
    for (const texture of [this.matrixTexture, this.boxTexture, this.lists.texture]) {
      whole.add(texture);
      texture.clearUpdateRanges();
      texture.needsUpdate = true;
    }
    for (const pages of this.pages.values()) for (const page of pages) page.restore();
    for (const { source, page, vertex, index } of this.places.values()) page.write(source, vertex, index);
    this.arrange();
  }

  /** Space for the instances of one model. It hears when one of them appears or vanishes. */
  takeSlots(count: number, watcher?: Watcher): number {
    let first = this.slots.take(count);
    while (first < 0) {
      const next = new Float32Array(this.matrices.length * 2);
      next.set(this.matrices);
      this.matrices = next;
      this.slots.extend(this.slotCount, this.slotCount);
      this.slotCount *= 2;
      this.matrixTexture.dispose();
      this.matrixTexture = dataTexture(next, ROW_SLOTS * 4);
      const boxes = new Float32Array(this.slotCount * 4), radii = new Float32Array(this.slotCount);
      boxes.set(this.boxData);
      radii.set(this.radii);
      this.boxData = boxes;
      this.radii = radii;
      this.boxTexture.dispose();
      this.boxTexture = dataTexture(boxes, ROW_SLOTS);
      this.sight.grow(this.slotCount);
      this.rows.clear();
      for (const mesh of this.meshes.values()) mesh._matricesTexture = this.matrixTexture;
      first = this.slots.take(count);
    }
    this.usedSlots = Math.max(this.usedSlots, first + count);
    this.sight.watchers.fill(watcher, first, first + count);
    return first;
  }

  giveSlots(first: number, count: number): void {
    this.sight.watchers.fill(undefined, first, first + count);
    this.slots.give(first, count);
  }

  /** Store an instance: 16 numbers of its matrix, its middle and radius, and its colour.
   * With half of its box it can be hidden or hide others. */
  setSlot(slot: number, matrices: Float32Array, at: number, spheres: Float32Array, middle: number, colors: Float32Array, color: number, half?: THREE.Vector3, part: number = PART.always): void {
    const { matrices: out, boxData } = this, to = slot * 16;
    half?.toArray(boxData, slot * 4);
    boxData[slot * 4 + 3] = part;
    this.radii[slot] = spheres[middle + 3];
    this.sight.show(slot);
    for (let k = 0; k < 15; k++) out[to + k] = matrices[at + k];
    for (let k = 0; k < 3; k++) out[to + 3 + k * 4] = spheres[middle + k];
    const channel = (k: number): number => Math.round(Math.sqrt(Math.min(1, Math.max(0, colors[color + k]))) * 255);
    out[to + 15] = channel(0) + channel(1) * 256 + channel(2) * 65_536;
    this.rows.add(Math.floor(slot / ROW_SLOTS));
    this.dirty = true;
  }

  /** An instance goes away or moves. What it has covered may show now. */
  uncover(slot: number): void {
    if (this.boxData[slot * 4 + 3] !== PART.cover || this.sight.hidden[slot]) return;
    const at = slot * 16;
    this.sight.leave(this.matrices[at + 3], this.matrices[at + 7], this.matrices[at + 11], this.radii[slot]);
  }

  /** Draw the parts of a model for each instance in the set. */
  add(set: PooledSet, parts: readonly ModelPart[], level: number, renderOrder: number): void {
    this.sets.add(set);
    for (const { geometry, levels, material } of parts) {
      const { drawRange } = levels[level];
      const place = this.place(geometry, material);
      const total = geometry.index?.count ?? geometry.getAttribute('position').count;
      const count = Math.min(drawRange.count, total - drawRange.start);
      if (count <= 0) { this.leave(geometry); continue; }
      const mesh = this.meshFor(place.page, material, renderOrder);
      const order = (levels[level].userData.drawOrder as number | undefined) ?? -1;
      const at = mesh.draws.findIndex(draw => draw.order > order);
      const draw = { set, start: place.index + drawRange.start, count, order };
      mesh.draws.splice(at < 0 ? mesh.draws.length : at, 0, draw);
      if (isSolid(material)) this.solidOf(place.page).draws.push(draw);
    }
    this.dirty = true;
  }

  remove(set: PooledSet, parts: readonly ModelPart[], level: number): void {
    if (!this.sets.delete(set)) return;
    const strip = ({ draws }: PoolMesh): boolean => {
      for (let i = draws.length - 1; i >= 0; i--) if (draws[i].set === set) draws.splice(i, 1);
      return draws.length === 0;
    };
    for (const [page, mesh] of this.solids) if (strip(mesh)) this.solids.delete(page);
    for (const [key, mesh] of this.meshes) {
      if (!strip(mesh)) continue;
      this.meshes.delete(key);
      this.order = undefined;
    }
    for (const { geometry, levels } of parts) if (levels[level].drawRange.count > 0) this.leave(geometry);
    this.dirty = true;
  }

  /** The drawn sets changed. */
  touch(): void { this.dirty = true; }

  /** Hand the lists of the visible instances to the GPU. Call it before drawing. */
  compose(): void {
    if (!this.dirty) return;
    this.dirty = false;
    this.revision++;
    this.lists.fill(this.sets, [...this.meshes.values(), ...this.solids.values()]);
    this.arrange();
    this.sync();
  }

  /** Give the renderer the first mesh of each shader. The others follow it. */
  private arrange(): void {
    this.order ??= [...this.meshes.values()].sort(compareSurfaces);
    const leaders: PoolMesh[] = [], arriving = new Set<THREE.BufferGeometry>();
    let followers: PoolMesh[] = [];
    for (const mesh of this.order) {
      if (!mesh.visible || !(mesh.material as THREE.Material).visible) continue;
      const last = leaders.at(-1), { geometry } = mesh;
      // The renderer only learns the buffers of a page from a mesh that it knows. Without
      // them a follower would draw nothing, and never again anything else.
      const drawable = drawn.has(geometry) || arriving.has(geometry);
      if (drawable && last && last.renderOrder === mesh.renderOrder && sameShader(last.material as THREE.Material, mesh.material as THREE.Material)) {
        followers.push(mesh);
        mesh.followers = [];
      } else {
        leaders.push(mesh);
        arriving.add(geometry);
        mesh.followers = followers = [];
      }
    }
    this.root.children = leaders;
  }

  /** The materials on the screen. */
  get shownMaterials(): Set<THREE.Material> {
    return new Set([...this.meshes.values()].filter(({ visible }) => visible).map(({ material }) => material as THREE.Material));
  }

  /** The texture with all instances. */
  get instances(): THREE.DataTexture { return this.matrixTexture; }

  /** Hand changed instances to the GPU. */
  sync(): void {
    if (this.rows.size) {
      update(this.matrixTexture, [...this.rows], ROW_SLOTS * 16);
      update(this.boxTexture, [...this.rows], ROW_SLOTS * 4);
    }
    this.rows.clear();
  }

  /** The texture with the boxes of all instances. */
  get boxes(): THREE.DataTexture { return this.boxTexture; }

  /** Everything solid that the last lists draw, with this material. */
  covers(material: THREE.Material): PoolMesh[] {
    const used = [...this.solids.values()].filter(mesh => mesh.visible);
    for (const mesh of used) { mesh.material = material; mesh._matricesTexture = this.matrixTexture; }
    return used;
  }

  /** Where the vertices of a detail level are. */
  find(geometry: THREE.BufferGeometry): { geometry: THREE.BufferGeometry; start: number; count: number } | undefined {
    const place = this.places.get(geometry.getAttribute('position'));
    if (!place) return undefined;
    const { start, count } = geometry.drawRange;
    const total = geometry.index?.count ?? geometry.getAttribute('position').count;
    return { geometry: place.page.geometry, start: place.index + start, count: Math.min(count, total - start) };
  }

  /** A mesh that needs the same shader as this material in the pool. */
  sample(geometry: THREE.BufferGeometry, material: THREE.Material): PoolMesh {
    return new PoolMesh(geometry, material, this.matrixTexture, this.lists.texture);
  }

  dispose(): void {
    this.matrixTexture.dispose();
    this.boxTexture.dispose();
    this.lists.texture.dispose();
    for (const pages of this.pages.values()) for (const page of pages) page.dispose();
    this.root.children = [];
    this.order = undefined;
    this.meshes.clear();
    this.solids.clear();
    this.pages.clear();
    this.places.clear();
    this.sets.clear();
  }

  private solidOf({ geometry }: Page): PoolMesh {
    let mesh = this.solids.get(geometry);
    // The material comes with the first use.
    if (!mesh) this.solids.set(geometry, mesh = this.sample(geometry, SOLID));
    return mesh;
  }

  private meshFor(page: Page, material: THREE.Material, renderOrder: number): PoolMesh {
    const order = renderOrder + ((material.userData.renderOrder as number | undefined) ?? 0);
    const key = `${material.uuid} ${page.geometry.uuid} ${order}`;
    let mesh = this.meshes.get(key);
    if (mesh) return mesh;
    mesh = new PoolMesh(page.geometry, material, this.matrixTexture, this.lists.texture);
    mesh.renderOrder = order;
    this.meshes.set(key, mesh);
    this.order = undefined;
    return mesh;
  }

  /** Copy the vertices of a model part into a page, or count one more user. Parts with
   * the same material share a page where they can, because only they draw together. */
  private place(geometry: THREE.BufferGeometry, material: THREE.Material): Place {
    const own = geometry.getAttribute('position');
    const known = this.places.get(own);
    if (known) { known.users++; return known; }
    const layout = Object.entries(geometry.attributes).map(([name, { itemSize, array, normalized }]) => `${name} ${itemSize} ${array.constructor.name} ${normalized}`).sort().join();
    let pages = this.pages.get(layout);
    if (!pages) this.pages.set(layout, pages = []);
    const used = (page: Page): number => page.materials.get(material) ?? 0;
    // A material without a home does not take the room that the others grow into.
    for (const page of pages.filter(one => used(one) > 0 || one.filled < SETTLE_SHARE).sort((a, b) => used(b) - used(a) || a.filled - b.filled)) {
      const at = page.add(geometry);
      if (at) return this.keep(own, material, { source: geometry, page, ...at, users: 1 });
    }
    const vertices = Math.max(own.count, Math.min(LARGEST_PAGE, FIRST_PAGE * 2 ** pages.length));
    const page = new Page(this.gl, geometry, vertices, Math.max(geometry.index?.count ?? own.count, vertices * INDEX_SHARE));
    pages.push(page);
    return this.keep(own, material, { source: geometry, page, ...page.add(geometry)!, users: 1 });
  }

  private keep(key: object, material: THREE.Material, place: Place): Place {
    place.page.materials.set(material, (place.page.materials.get(material) ?? 0) + 1);
    this.places.set(key, place);
    return place;
  }

  private leave(geometry: THREE.BufferGeometry): void {
    const own = geometry.getAttribute('position');
    const place = this.places.get(own);
    if (!place || --place.users > 0) return;
    const { page } = place;
    page.remove(geometry, place);
    this.places.delete(own);
    if (page.filled > 0) return;
    for (const pages of this.pages.values()) if (pages.includes(page)) pages.splice(pages.indexOf(page), 1);
    page.dispose();
  }
}

/** Upload rows of a texture. */
function update(texture: THREE.DataTexture, rows: readonly number[], size: number): void {
  if (rows.length > MAX_ROWS) whole.add(texture);
  if (whole.has(texture)) texture.clearUpdateRanges();
  else for (const row of rows) texture.addUpdateRange(row * size, size);
  texture.needsUpdate = true;
}

/** The pool behind each parent object. */
const pools = new WeakMap<THREE.Object3D, DrawPool>();
export function poolOf(parent: THREE.Object3D): DrawPool | undefined { return pools.get(parent); }

/** A pool for everything below these parents. Undefined when the browser cannot draw
 * several models at once; each of them then costs a call. */
export function createPool(renderer: THREE.WebGLRenderer, parents: readonly THREE.Object3D[]): DrawPool | undefined {
  if (!renderer.extensions.has('WEBGL_multi_draw')) return undefined;
  const pool = new DrawPool(renderer.getContext() as WebGL2RenderingContext);
  renderer.domElement.addEventListener('webglcontextrestored', () => { pool.restore(); });
  for (const parent of parents) pools.set(parent, pool);
  return pool;
}
