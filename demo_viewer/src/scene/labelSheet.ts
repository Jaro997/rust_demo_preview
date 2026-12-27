import * as THREE from 'three';

// All labels in one texture, so that one draw call shows them. As sprites, each of them was an
// object of the renderer with a texture of its own.

/** Pixels of the sheet from left to right, and the smallest piece of them that a label takes. */
export const SHEET_WIDTH = 2048;
const STEP = SHEET_WIDTH / 32;
const START_HEIGHT = 512;
/** Shelves differ at least by this many pixels, so that labels of nearly the same height share them. */
const RISE = 4;

/** Where the picture of a label lies, in pixels from the upper left corner. */
export interface Cell { readonly x: number; readonly y: number; readonly width: number; readonly height: number; readonly shelf: Shelf; readonly mask: number }
interface Shelf { readonly y: number; readonly height: number; used: number }

/** Finds room for the pictures. Each shelf holds pictures of one height. */
export class Shelves {
  height: number;
  private readonly most: number;
  private readonly shelves: Shelf[] = [];
  private end = 0;

  constructor(height: number, most: number) {
    this.height = height;
    this.most = most;
  }

  /** Undefined when the sheet is full. */
  take(width: number, height: number): Cell | undefined {
    const steps = Math.ceil(width / STEP), high = Math.ceil(height / RISE) * RISE;
    if (steps > 32 || steps < 1) return undefined;
    const run = steps === 32 ? -1 : (1 << steps) - 1;
    for (const shelf of this.shelves) {
      if (shelf.height !== high) continue;
      for (let at = 0; at + steps <= 32; at++) if ((shelf.used & (run << at)) === 0) return this.place(shelf, at, run << at, width, height);
    }
    if (this.end + high > this.height) return undefined;
    const shelf = { y: this.end, height: high, used: 0 };
    this.shelves.push(shelf);
    this.end += high;
    return this.place(shelf, 0, run, width, height);
  }

  private place(shelf: Shelf, at: number, mask: number, width: number, height: number): Cell {
    shelf.used |= mask;
    return { x: at * STEP, y: shelf.y, width, height, shelf, mask };
  }

  give({ shelf, mask }: Cell): void { shelf.used &= ~mask; }

  /** Begin anew, twice as high when that is possible. All cells are void after this. */
  restart(): void {
    this.shelves.length = this.end = 0;
    this.height = Math.min(this.height * 2, this.most);
  }
}

const VERTEX = /* glsl */`
attribute vec3 place;
attribute vec2 size;
attribute vec4 area;
varying vec2 vAt;
varying vec4 vInside;
#ifdef KEPT
  uniform mat4 keptView, keptLens;
  varying vec4 vKept;
  varying float vAway;
#endif
void main() {
  vec4 at = modelViewMatrix * vec4( place, 1.0 );
  at.xy += position.xy * size;
  gl_Position = projectionMatrix * at;
  #ifdef KEPT
    vec4 there = keptView * vec4( place, 1.0 );
    vAway = - there.z;
    there.xy += position.xy * size;
    vKept = keptLens * there;
  #endif
  vAt = area.xy + vec2( position.x + 0.5, 0.5 - position.y ) * area.zw;
  vInside = vec4( area.xy + 0.5, area.xy + area.zw - 0.5 );
}`;
const FRAGMENT = /* glsl */`
uniform sampler2D sheet;
varying vec2 vAt;
varying vec4 vInside;
#ifdef KEPT
  uniform sampler2D depths;
  uniform bool throughWalls;
  varying vec4 vKept;
  varying float vAway;
#endif
void main() {
  #ifdef KEPT
    // Below zero is what the player holds. It covers all names.
    float depth = texture2D( depths, vKept.xy / vKept.w * 0.5 + 0.5 ).r;
    if ( depth < 0.0 || ( ! throughWalls && depth < vAway ) ) discard;
  #endif
  // No pixel of the label next to it.
  gl_FragColor = texture2D( sheet, clamp( vAt, vInside.xy, vInside.zw ) / vec2( textureSize( sheet, 0 ) ) );
  #include <colorspace_fragment>
}`;
/** Numbers of one label: its place, its size in metres, and its area of the sheet. */
const STRIDE = 9;

/** The part of the renderer that the type declarations leave out. */
interface State { pixelStorei(name: number, value: number | boolean): void; bindTexture(target: number, texture: WebGLTexture): void }

export function labelMaterial(sheet: THREE.Texture | null): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({ name: 'label', uniforms: { sheet: { value: sheet } }, vertexShader: VERTEX, fragmentShader: FRAGMENT, transparent: true, depthTest: false, depthWrite: false, toneMapped: false });
}

/** A finished picture that labels go on top of. */
export interface KeptPicture { readonly depths: THREE.Texture; readonly camera: THREE.Camera }

/** The same for labels that go on top of a finished picture. */
function keptMaterial(sheet: THREE.Texture): THREE.ShaderMaterial {
  const material = labelMaterial(sheet);
  material.defines.KEPT = '';
  Object.assign(material.uniforms, { depths: { value: null }, throughWalls: { value: true }, keptView: { value: new THREE.Matrix4() }, keptLens: { value: new THREE.Matrix4() } });
  return material;
}

/** Room for `most` labels at the same time. */
export function labelGeometry(most: number): THREE.InstancedBufferGeometry {
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0], 3));
  geometry.setIndex([0, 1, 2, 0, 2, 3]);
  const numbers = new THREE.InstancedInterleavedBuffer(new Float32Array(most * STRIDE), STRIDE).setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute('place', new THREE.InterleavedBufferAttribute(numbers, 3, 0));
  geometry.setAttribute('size', new THREE.InterleavedBufferAttribute(numbers, 2, 3));
  geometry.setAttribute('area', new THREE.InterleavedBufferAttribute(numbers, 4, 5));
  geometry.instanceCount = 0;
  return geometry;
}

/** The labels of a picture. */
export class LabelSheet {
  readonly mesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>;
  readonly shelves: Shelves;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly numbers: THREE.InstancedInterleavedBuffer;
  private texture: THREE.FramebufferTexture;
  private readonly usual: THREE.ShaderMaterial;
  private kept?: THREE.ShaderMaterial;

  constructor(renderer: THREE.WebGLRenderer, most: number) {
    this.renderer = renderer;
    this.shelves = new Shelves(START_HEIGHT, Math.min(renderer.capabilities.maxTextureSize, 8192));
    this.texture = this.create();
    const geometry = labelGeometry(most);
    this.numbers = (geometry.getAttribute('place') as THREE.InterleavedBufferAttribute).data as THREE.InstancedInterleavedBuffer;
    this.mesh = new THREE.Mesh(geometry, this.usual = labelMaterial(this.texture));
    this.mesh.renderOrder = 10;
    this.mesh.frustumCulled = this.mesh.visible = false;
  }

  private create(): THREE.FramebufferTexture {
    // Only storage, without pixels to send.
    const texture = new THREE.FramebufferTexture(SHEET_WIDTH, this.shelves.height);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.minFilter = texture.magFilter = THREE.LinearFilter;
    return texture;
  }

  /** Labels show through walls. */
  set throughWalls(on: boolean) { this.usual.depthTest = !on; }

  /** The labels go on top of this picture, or into the world with null. */
  over(picture: KeptPicture | null): void {
    if (!picture) { this.mesh.material = this.usual; return; }
    const { uniforms } = this.mesh.material = this.kept ??= keptMaterial(this.texture);
    uniforms.sheet.value = this.texture;
    uniforms.depths.value = picture.depths;
    uniforms.throughWalls.value = !this.usual.depthTest;
    (uniforms.keptView.value as THREE.Matrix4).copy(picture.camera.matrixWorldInverse);
    (uniforms.keptLens.value as THREE.Matrix4).copy(picture.camera.projectionMatrix);
  }

  /** Begin with an empty sheet, which is larger when that is possible. */
  restart(): void {
    this.shelves.restart();
    this.texture.dispose();
    this.mesh.material.uniforms.sheet.value = this.usual.uniforms.sheet.value = this.texture = this.create();
  }

  /** Take the upper left part of a canvas as the picture of a label. */
  paint({ x, y, width, height }: Cell, canvas: HTMLCanvasElement): void {
    const { renderer, texture } = this;
    renderer.initTexture(texture);
    const gl = renderer.getContext() as WebGL2RenderingContext, state = renderer.state as unknown as State;
    state.bindTexture(gl.TEXTURE_2D, (renderer.properties.get(texture) as { __webglTexture: WebGLTexture }).__webglTexture);
    state.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    state.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    state.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, x, y, width, height, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
  }

  /** Put a label into the picture. Later ones cover earlier ones. */
  show(number: number, place: THREE.Vector3, width: number, height: number, cell: Cell): void {
    const { array } = this.numbers, at = number * STRIDE;
    array[at] = place.x; array[at + 1] = place.y; array[at + 2] = place.z;
    array[at + 3] = width; array[at + 4] = height;
    array[at + 5] = cell.x; array[at + 6] = cell.y; array[at + 7] = cell.width; array[at + 8] = cell.height;
  }

  /** So many labels are in the picture. */
  finish(count: number): void {
    const { mesh, numbers } = this;
    mesh.geometry.instanceCount = count;
    mesh.visible = count > 0;
    if (!count) return;
    numbers.clearUpdateRanges();
    numbers.addUpdateRange(0, count * STRIDE);
    numbers.needsUpdate = true;
  }

  dispose(): void {
    this.texture.dispose();
    this.mesh.geometry.dispose();
    this.usual.dispose();
    this.kept?.dispose();
  }
}
