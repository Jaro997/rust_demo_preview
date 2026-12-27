import * as THREE from 'three';
import type { CullView } from './cullView.ts';
import { moveNear, ROW_SLOTS, type DrawPool } from './drawPool.ts';
import { LOOKS } from './sight.ts';
import { bakeMaterial, TextureBaker } from './world/textureBaker.ts';

// Most of a base is behind its walls. After a picture, the solid things in it are drawn
// once more as plain depth, and the graphics card compares the box of every instance
// with that. The answer comes some pictures later, without anybody waiting for it. So
// the question is about the place where the camera will be then, with some room around
// it, and what changes in between shows at once whatever may be behind it.

/** Leave out what is behind solid things. Without it everything in the view draws. */
export const HIDE_COVERED = true;

/** Questions that can be on their way at the same time. */
const MAX_FLIGHTS = 3;
/** Pictures from one question to the next. Each answer costs the page some time. */
const EVERY = 3;
/** An answer has room for these shares of the way of the last picture and of its change,
 * plus some metres. */
const ROOM = { way: EVERY / 2 + 1, change: 8, rest: 0.08 };
/** Places in a pixel where the smooth edges look, in pixels from its middle. */
const CORNERS = [[-0.125, -0.375], [0.375, -0.125], [-0.375, 0.125], [0.125, 0.375]] as const;
/** More metres than this between two pictures are a jump, not a way. */
const JUMP = 4;
/** A narrower lens sees smaller gaps. */
const ZOOM = 1.1;
/** Pixels in one step of the coarse depths. */
const TILE = 8;

const COVER_VERTEX = /* glsl */`
#include <batching_pars_vertex>
uniform highp sampler2D poolBoxes;
void main() {
  poolFetch();
  #include <batching_vertex>
  #include <begin_vertex>
  #include <project_vertex>
  // What moves could be gone before the answer is there.
  if ( texelFetch( poolBoxes, ivec2( poolSlot % ${ROW_SLOTS}, poolSlot / ${ROW_SLOTS} ), 0 ).w < 1.5 ) gl_Position = vec4( 0.0, 0.0, -9.0, 1.0 );
}
`;

/** Farthest and nearest depth of a tile. Near things have the larger depth. */
const tileShader = (range: string): string => /* glsl */`
uniform sampler2D depths;
out vec4 outColor;
void main() {
  ivec2 from = ivec2( gl_FragCoord.xy ) * ${TILE}, last = textureSize( depths, 0 ) - 1;
  vec2 range = vec2( 1.0, 0.0 );
  for ( int y = 0; y < ${TILE}; y ++ ) for ( int x = 0; x < ${TILE}; x ++ ) {
    vec2 part = texelFetch( depths, min( from + ivec2( x, y ), last ), 0 ).${range};
    range = vec2( min( range.x, part.x ), max( range.y, part.y ) );
  }
  outColor = vec4( range, 0.0, 1.0 );
}
`;

/** Each bit of a pixel answers for one slot: 1 is hidden. */
const ANSWERS = /* glsl */`
uniform sampler2D poolPlaces;
uniform sampler2D poolBoxes;
uniform sampler2D tiles;
uniform sampler2D wideTiles;
uniform mat4 eyeView;
uniform mat4 lens;
/** Pixels of the picture. */
uniform vec2 size;
/** Metres that the camera may go. */
uniform float room;
out vec4 outColor;
bool outside( vec2 low, vec2 high ) { return min( low.x, low.y ) < 0.0 || any( greaterThan( high, size ) ); }
bool open( sampler2D depths, ivec2 from, ivec2 to, float limit ) {
  for ( int j = from.y; j <= to.y; j ++ ) for ( int i = from.x; i <= to.x; i ++ ) if ( texelFetch( depths, ivec2( i, j ), 0 ).r <= limit ) return true;
  return false;
}
bool hidden( int slot ) {
  ivec2 cell = ivec2( slot % ${ROW_SLOTS}, slot / ${ROW_SLOTS} );
  vec4 box = texelFetch( poolBoxes, cell, 0 );
  if ( box.w < 0.5 ) return false;
  cell.x *= 4;
  vec4 x = texelFetch( poolPlaces, cell, 0 ), y = texelFetch( poolPlaces, cell + ivec2( 1, 0 ), 0 ), z = texelFetch( poolPlaces, cell + ivec2( 2, 0 ), 0 );
  vec3 middle = ( eyeView * vec4( x.w, y.w, z.w, 1.0 ) ).xyz;
  mat3 turn = mat3( eyeView );
  vec3 a = turn * x.xyz * box.x, b = turn * y.xyz * box.y, c = turn * z.xyz * box.z;
  // The nearest point, with room for simplified shapes and for the camera.
  float near = - middle.z - abs( a.z ) - abs( b.z ) - abs( c.z );
  near -= room + 0.02 + 0.002 * near;
  if ( near < 0.1 ) return false;
  vec2 low = vec2( 1e9 ), high = vec2( -1e9 );
  for ( int k = 0; k < 8; k ++ ) {
    vec3 corner = middle + ( ( k & 1 ) == 0 ? a : - a ) + ( ( k & 2 ) == 0 ? b : - b ) + ( ( k & 4 ) == 0 ? c : - c );
    vec2 at = vec2( lens[ 0 ][ 0 ], lens[ 1 ][ 1 ] ) * corner.xy / - corner.z;
    low = min( low, at );
    high = max( high, at );
  }
  low = ( low * 0.5 + 0.5 ) * size - 2.0;
  high = ( high * 0.5 + 0.5 ) * size + 2.0;
  // Nobody knows about what is outside the picture.
  if ( outside( low, high ) ) return false;
  float closest = 0.0;
  ivec2 from = ivec2( low ) / ${TILE * TILE}, to = ivec2( high ) / ${TILE * TILE};
  for ( int j = from.y; j <= to.y; j ++ ) for ( int i = from.x; i <= to.x; i ++ ) closest = max( closest, texelFetch( wideTiles, ivec2( i, j ), 0 ).g );
  // When the camera goes, the nearest cover moves most against what is behind it.
  float cover = lens[ 3 ][ 2 ] / ( closest + lens[ 2 ][ 2 ] );
  float shift = room * lens[ 1 ][ 1 ] * 0.5 * size.y * max( 0.0, 1.0 / max( cover - room, 0.05 ) - 1.0 / ( near + room ) );
  low -= shift;
  high += shift;
  if ( outside( low, high ) ) return false;
  float limit = lens[ 3 ][ 2 ] / near - lens[ 2 ][ 2 ];
  from = ivec2( low ) / ${TILE};
  to = ivec2( high ) / ${TILE};
  bool small = max( to.x - from.x, to.y - from.y ) < 12;
  return small ? ! open( tiles, from, to, limit ) : ! open( wideTiles, from / ${TILE}, to / ${TILE}, limit );
}
void main() {
  int first = ( int( gl_FragCoord.y ) * ${ROW_SLOTS / 32} + int( gl_FragCoord.x ) ) * 32;
  ivec4 bits = ivec4( 0 );
  for ( int i = 0; i < 32; i ++ ) if ( hidden( first + i ) ) bits[ i >> 3 ] |= 1 << ( i & 7 );
  outColor = vec4( bits ) / 255.0;
}
`;

/** Where the camera was for a question, and what an answer allows. Covers that are nearer
 * than `cut` did not count. */
interface Stand { x: number; y: number; z: number; room: number; pixels: number; cut: number }
/** The camera, and how many metres before it can be cut off until the answer is there. */
interface Eyes { readonly camera: THREE.PerspectiveCamera; readonly deepestCut: number }
/** A question to the graphics card. */
interface Flight extends Stand { readonly buffer: WebGLBuffer; bytes: number; fence: WebGLSync | null; serial: number; rows: number; asked: number }

/** Finds the instances of the pool that nobody can see. */
export class Occlusion {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly gl: WebGL2RenderingContext;
  private readonly pool: DrawPool;
  private readonly baker: TextureBaker;
  private readonly depth: THREE.WebGLRenderTarget;
  private readonly tiles: THREE.WebGLRenderTarget;
  private readonly wideTiles: THREE.WebGLRenderTarget;
  private readonly answers: THREE.WebGLRenderTarget;
  private readonly stage = new THREE.Scene();
  private readonly cover: THREE.ShaderMaterial;
  private readonly first: THREE.RawShaderMaterial;
  private readonly next: THREE.RawShaderMaterial;
  private readonly ask: THREE.RawShaderMaterial;
  private readonly boxes: THREE.IUniform<THREE.Texture | null> = { value: null };
  private readonly flights: Flight[] = [];
  private readonly idle: Flight[] = [];
  /** The question whose answer is in `bits` and not in use yet. */
  private read?: Flight;
  /** Where the last answer comes from. */
  private known?: Stand;
  private readonly eye = new THREE.Vector3();
  /** Way of the camera since the last picture, and how much it differs from the one before. */
  private readonly way = new THREE.Vector3();
  private change = 0;
  /** Number of this picture, and the pictures that the last answer took. */
  private picture = 0;
  private delay = 2;
  /** The picture of the last question. */
  private last = 0;
  /** View and contents of the last question, and how often it was asked. */
  private asked = '';
  private times = 0;
  /** The camera of the question. */
  private readonly camera = new THREE.PerspectiveCamera();
  private bits = new Uint32Array(0);

  constructor(renderer: THREE.WebGLRenderer, pool: DrawPool) {
    this.renderer = renderer;
    this.gl = renderer.getContext() as WebGL2RenderingContext;
    this.pool = pool;
    pool.sight.watched = true;
    this.baker = new TextureBaker(renderer);
    const depthTexture = new THREE.DepthTexture(1, 1, THREE.FloatType);
    this.depth = new THREE.WebGLRenderTarget(1, 1, { depthTexture, format: THREE.RedFormat, generateMipmaps: false });
    const plain = { depthBuffer: false, generateMipmaps: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter } as const;
    this.tiles = new THREE.WebGLRenderTarget(1, 1, { ...plain, format: THREE.RGFormat, type: THREE.FloatType });
    this.wideTiles = new THREE.WebGLRenderTarget(1, 1, { ...plain, format: THREE.RGFormat, type: THREE.FloatType });
    this.answers = new THREE.WebGLRenderTarget(ROW_SLOTS / 32, 1, plain);
    this.stage.matrixWorldAutoUpdate = false;
    this.cover = new THREE.ShaderMaterial({ name: 'cover', vertexShader: COVER_VERTEX, fragmentShader: 'void main() {}', colorWrite: false, toneMapped: false, blending: THREE.NoBlending, uniforms: { poolBoxes: this.boxes } });
    this.first = bakeMaterial(tileShader('rr'), { depths: { value: depthTexture } });
    this.next = bakeMaterial(tileShader('rg'), { depths: { value: this.tiles.texture } });
    this.ask = bakeMaterial(ANSWERS, {
      poolPlaces: { value: null }, poolBoxes: this.boxes, tiles: { value: this.tiles.texture }, wideTiles: { value: this.wideTiles.texture },
      eyeView: { value: new THREE.Matrix4() }, lens: { value: new THREE.Matrix4() }, size: { value: new THREE.Vector2() }, room: { value: 0 },
    });
    renderer.domElement.addEventListener('webglcontextrestored', this.restore);
  }

  /** Whether this graphics card can do it. */
  static supported(renderer: THREE.WebGLRenderer): boolean {
    return renderer.extensions.has('EXT_color_buffer_float') && renderer.state.buffers.depth.getReversed();
  }

  /** Use the last answer. Call it before the batches choose what draws. */
  collect(view: CullView): void {
    const { pool, eye, way, read } = this;
    this.picture++;
    const x = view.x - eye.x, y = view.y - eye.y, z = view.z - eye.z;
    eye.set(view.x, view.y, view.z);
    const jump = Math.hypot(x, y, z) > JUMP;
    this.change = jump ? 0 : Math.hypot(x - way.x, y - way.y, z - way.z);
    if (jump) way.set(0, 0, 0);
    else way.set(x, y, z);
    const holds = (stand: Stand): boolean => Math.hypot(view.x - stand.x, view.y - stand.y, view.z - stand.z) <= stand.room && view.pixels <= stand.pixels * ZOOM && view.cut <= stand.cut;
    if (read) {
      this.read = undefined;
      this.delay = this.picture - read.asked;
      this.idle.push(read);
      if (holds(read)) {
        pool.sight.answer(this.bits, read.serial, view, pool);
        this.known = { ...read };
      }
    }
    if (this.known && !holds(this.known)) {
      pool.sight.reveal();
      this.known = undefined;
    }
    pool.sight.open(view, pool);
  }

  /** Read an answer that has arrived. The page waits until the browser has handed all
   * earlier commands to the graphics card. So call it late in the work without
   * commands, when hardly any are left. A slow answer is no reason to ask less often:
   * what may be seen again would draw meanwhile, and the next answer be slower still. */
  fetch(): void {
    const { gl, flights } = this;
    if (this.read || !flights.length || gl.getSyncParameter(flights[0].fence!, gl.SYNC_STATUS) !== gl.SIGNALED) return;
    const flight = this.read = flights.shift()!;
    gl.deleteSync(flight.fence);
    flight.fence = null;
    const words = flight.rows * ROW_SLOTS / 32;
    if (this.bits.length !== words) this.bits = new Uint32Array(words);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, flight.buffer);
    gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, this.bits);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
  }

  /** Ask what can be seen, after the picture is drawn. Without changes it asks a few
   * times more, until all corners of the pixels had their turn. */
  request(view: CullView, { camera, deepestCut }: Eyes, width: number, height: number): void {
    const { renderer, gl, pool, ask: { uniforms }, depth, tiles, wideTiles, answers } = this;
    const state = `${view.version} ${pool.sight.version} ${pool.revision}`;
    if ((state === this.asked && this.times >= LOOKS) || this.flights.length >= MAX_FLIGHTS) return;
    // After a jump the first answers matter most.
    if (pool.sight.known && this.picture - this.last < EVERY) return;
    const covers = pool.covers(this.cover);
    if (!covers.length) return;
    this.times = state === this.asked ? this.times + 1 : 1;
    this.asked = state;
    this.last = this.picture;
    depth.setSize(width, height);
    tiles.setSize(Math.ceil(width / TILE), Math.ceil(height / TILE));
    wideTiles.setSize(Math.ceil(tiles.width / TILE), Math.ceil(tiles.height / TILE));
    const rows = Math.ceil(pool.usedSlots / ROW_SLOTS);
    if (answers.height < rows) answers.setSize(ROW_SLOTS / 32, 2 ** Math.ceil(Math.log2(rows)));
    this.boxes.value = pool.boxes;
    uniforms.poolPlaces.value = pool.instances;
    const { way, delay, camera: probe } = this;
    const serial = pool.sight.ask();
    const corner = CORNERS[serial % CORNERS.length];
    const extra = ROOM.way * way.length() + ROOM.change * this.change;
    probe.copy(camera, false);
    // The middle of the way on which the answer counts.
    probe.position.addScaledVector(way, delay + EVERY / 2);
    // From a little beside the way, a gap that is about to open already shows.
    probe.translateX(corner[0] * extra).translateY(corner[1] * extra);
    probe.updateMatrixWorld();
    const room = ROOM.rest + extra, cut = deepestCut > 0 ? deepestCut + room : 0;
    if (cut > camera.near) moveNear(probe.projectionMatrix, camera, cut);
    (uniforms.eyeView.value as THREE.Matrix4).copy(probe.matrixWorldInverse);
    (uniforms.lens.value as THREE.Matrix4).copy(probe.projectionMatrix);
    probe.projectionMatrix.elements[8] += corner[0] * 2 / width;
    probe.projectionMatrix.elements[9] += corner[1] * 2 / height;
    (uniforms.size.value as THREE.Vector2).set(width, height);
    uniforms.room.value = room;

    const { autoClear } = renderer;
    const before = renderer.getRenderTarget();
    renderer.autoClear = false;
    renderer.setRenderTarget(depth);
    renderer.clear(false, true, false);
    this.stage.children = covers;
    renderer.render(this.stage, probe);
    this.stage.children = [];
    this.baker.draw(this.first, tiles);
    this.baker.draw(this.next, wideTiles);
    this.baker.draw(this.ask, answers);

    const flight = this.idle.pop() ?? { buffer: gl.createBuffer(), bytes: 0, fence: null, serial: 0, rows: 0, asked: 0, x: 0, y: 0, z: 0, room: 0, pixels: 0, cut: 0 };
    renderer.setRenderTarget(answers);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, flight.buffer);
    if (flight.bytes < rows * ROW_SLOTS / 8) {
      flight.bytes = answers.height * ROW_SLOTS / 8;
      gl.bufferData(gl.PIXEL_PACK_BUFFER, flight.bytes, gl.STREAM_READ);
    }
    gl.readPixels(0, 0, ROW_SLOTS / 32, rows, gl.RGBA, gl.UNSIGNED_BYTE, 0);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    renderer.setRenderTarget(before);
    renderer.autoClear = autoClear;
    this.flights.push(Object.assign(flight, {
      fence: gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0), serial, rows, asked: this.picture,
      x: probe.position.x, y: probe.position.y, z: probe.position.z, room, pixels: view.pixels, cut: deepestCut,
    }));
  }

  /** The browser lost everything on the graphics card. */
  private readonly restore = (): void => {
    this.flights.length = this.idle.length = 0;
    this.read = undefined;
    this.known = undefined;
    this.asked = '';
    this.pool.sight.reset();
  };

  dispose(): void {
    this.renderer.domElement.removeEventListener('webglcontextrestored', this.restore);
    this.pool.sight.watched = false;
    for (const { buffer, fence } of [...this.flights, ...this.idle, ...(this.read ? [this.read] : [])]) { this.gl.deleteBuffer(buffer); this.gl.deleteSync(fence); }
    this.depth.depthTexture?.dispose();
    for (const item of [this.depth, this.tiles, this.wideTiles, this.answers, this.cover, this.first, this.next, this.ask, this.baker]) item.dispose();
  }
}
