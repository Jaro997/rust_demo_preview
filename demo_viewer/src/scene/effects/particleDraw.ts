import * as THREE from 'three';
import { blendOf, PAINT, particleMaterial, ROW, TEXELS, type PaintValues } from './particleLook.ts';
import { BEFORE_UNIT, shareFor, SmokeLayer, type SmokeShare } from './smokeLayer.ts';
import { BEHIND, IN_FRONT, placesOf, RANGE } from './smokeOrder.ts';
import { EFFECT_ORDER } from './solidDraw.ts';

/** Most particles in one picture. */
export const MAX_DRAWN = 6120;
/** Numbers of a particle. */
export const NUMBERS = TEXELS * 4;

/** Written particles of a system. */
export interface Block { data: Float32Array; count: number }

/** Uniforms of a program, as the renderer keeps them. A picture has its unit in the cache. */
interface Uniforms { readonly map: Record<string, { readonly cache: number[]; readonly addr: WebGLUniformLocation } | undefined>; setValue(gl: WebGL2RenderingContext, name: string, value: unknown): void }
/** A program as the renderer keeps it. */
interface Used { readonly program: WebGLProgram; getUniforms(): Uniforms }
const PICTURES = ['map', 'glowMap', 'lightAbove', 'lightBelow'] as const, NUMBER_VALUES = ['paint', 'cutoff', 'tint', 'mask'] as const;

/** Holds the particles of a picture and draws them in the order in which they came.
 * Neighbours with the same look share one draw. */
export class ParticleDraw {
  readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  readonly texture: { value: THREE.DataTexture };
  readonly data = new Float32Array(MAX_DRAWN * NUMBERS);
  count = 0;
  /** Particles that the current draw begins with, and its look. */
  private first = 0;
  private look = -1;
  /** Pixels that the current draw covers with large smoke. */
  private area = 0;
  /** Large smoke gets one pixel for so many of the picture along each side. One is off.
   * With two, smoke that is blurred enough gets one for four, which looks the same. */
  smokeShare: SmokeShare = 2;
  /** What the last picture had. */
  private share: SmokeShare = 1;
  private layer?: SmokeLayer;
  /** The small picture has been in use. */
  private warm = false;
  /** Pixels that large smoke covers, each layer counted, and those of them with a very
   * blurred picture. */
  smoke = 0;
  private blurred = 0;
  /** RANGE numbers for each draw. */
  private readonly ranges: number[] = [];
  /** Where each draw is among the large smoke. */
  private readonly places: number[] = [];
  private looks: readonly PaintValues[] = [];
  /** The graphics card does not have the last particles yet. */
  private fresh = false;

  constructor() {
    const texture = new THREE.DataTexture(this.data, ROW, MAX_DRAWN * TEXELS / ROW, THREE.RGBAFormat, THREE.FloatType);
    texture.needsUpdate = true;
    this.texture = { value: texture };
    const corners = new Uint16Array(MAX_DRAWN * 6);
    for (let i = 0; i < MAX_DRAWN; i++) corners.set([0, 1, 2, 2, 3, 0].map(corner => corner + i * 4), i * 6);
    const geometry = new THREE.BufferGeometry();
    geometry.setIndex(new THREE.BufferAttribute(corners, 1));
    // The renderer prepares everything and draws nothing. The looks follow then.
    geometry.setDrawRange(0, 0);
    this.mesh = new THREE.Mesh(geometry, particleMaterial(this.texture));
    this.mesh.onAfterRender = (renderer, _scene, camera, _geometry, material) => { this.paint(renderer, camera, material as THREE.ShaderMaterial); };
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = EFFECT_ORDER + 1;
    this.mesh.visible = false;
  }

  get draws(): number { return this.ranges.length / RANGE; }

  begin(): void {
    this.count = this.first = this.area = this.smoke = this.blurred = 0;
    this.look = -1;
    this.ranges.length = 0;
  }

  /** The next particles have this look. */
  use(look: number): void {
    if (look === this.look) return;
    this.close();
    this.look = look;
  }

  /** Add one picture: its middle, half of its width and height, its colour, the part
   * of the texture, its glow, and how it fades at a surface. */
  add(middle: THREE.Vector3, right: THREE.Vector3, up: THREE.Vector3, color: ArrayLike<number>, frame: ArrayLike<number>, glow = 0, soft = 0, surface?: THREE.Vector4): void {
    if (this.count >= MAX_DRAWN) return;
    const { data } = this, to = this.count++ * NUMBERS;
    data[to] = middle.x;
    data[to + 1] = middle.y;
    data[to + 2] = middle.z;
    data[to + 3] = glow;
    data[to + 4] = right.x;
    data[to + 5] = right.y;
    data[to + 6] = right.z;
    data[to + 7] = soft;
    data[to + 8] = up.x;
    data[to + 9] = up.y;
    data[to + 10] = up.z;
    data[to + 11] = 0;
    for (let i = 0; i < 4; i++) {
      data[to + 12 + i] = color[i];
      data[to + 16 + i] = frame[i];
    }
    data[to + 20] = surface ? surface.x : 0;
    data[to + 21] = surface ? surface.y : 0;
    data[to + 22] = surface ? surface.z : 0;
    data[to + 23] = surface ? surface.w : 0;
  }

  /** The particles since `first` are large smoke that covers `area` pixels, `blurred` of
   * them with a very blurred picture, or anything else with zero. Both kinds never share
   * a draw. */
  large(first: number, area: number, blurred: number): void {
    if (this.count === first) return;
    if (first > this.first && area > 0 !== this.area > 0) {
      this.ranges.push(this.first, first - this.first, this.look, this.area);
      this.first = first;
      this.area = 0;
    }
    this.area += area;
    this.smoke += area;
    this.blurred += blurred;
  }

  /** Keep the particles since `first` for later pictures. */
  keep(first: number, block: Block): void {
    const { count } = this, size = (count - first) * NUMBERS;
    if (block.data.length < size) block.data = new Float32Array(size * 2);
    block.data.set(this.data.subarray(first * NUMBERS, count * NUMBERS));
    block.count = count - first;
  }

  /** Add particles of an earlier picture. Only small effects keep them. */
  again({ data, count }: Block): void {
    const first = this.count, used = Math.min(count, MAX_DRAWN - this.count);
    this.data.set(used === data.length / NUMBERS ? data : data.subarray(0, used * NUMBERS), this.count * NUMBERS);
    this.count += used;
    this.large(first, 0, 0);
  }

  private close(): void {
    if (this.count > this.first) this.ranges.push(this.first, this.count - this.first, this.look, this.area);
    this.first = this.count;
    this.area = 0;
  }

  /** Hand the particles to the graphics card. */
  end(looks: readonly PaintValues[]): void {
    this.close();
    this.mesh.visible = this.count > 0;
    if (!this.count) return;
    this.looks = looks;
    this.fresh = true;
  }

  /** Hand the used rows to the graphics card at once. The renderer would send each row
   * by itself. */
  private send({ state, properties }: THREE.WebGLRenderer, gl: WebGL2RenderingContext, uniforms: Uniforms): void {
    const unit = uniforms.map.particles?.cache[0], known = properties.get(this.texture.value) as { __webglTexture?: WebGLTexture };
    if (!this.fresh || unit === undefined || !known.__webglTexture) return;
    this.fresh = false;
    state.activeTexture(gl.TEXTURE0 + unit);
    state.bindTexture(gl.TEXTURE_2D, known.__webglTexture);
    for (const name of [gl.UNPACK_FLIP_Y_WEBGL, gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, gl.UNPACK_ROW_LENGTH]) state.pixelStorei(name, 0);
    state.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    state.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, ROW, Math.ceil(this.count * TEXELS / ROW), gl.RGBA, gl.FLOAT, this.data);
  }

  /** The small picture, when it pays off for this one. */
  private layerFor(gl: WebGL2RenderingContext, width: number, height: number): SmokeLayer | null {
    this.share = shareFor(this.smokeShare, this.smoke / (width * height), this.blurred / this.smoke, this.share);
    // The browser builds its programs from the first particle on, long before it is needed.
    this.layer ??= new SmokeLayer(gl);
    return this.layer.ready && (this.share > 1 || !this.warm) ? this.layer : null;
  }

  /** Draw all looks one after the other. The renderer would spend much more time on
   * each of them as a material of its own. */
  private paint(renderer: THREE.WebGLRenderer, camera: THREE.Camera, material: THREE.ShaderMaterial): void {
    const gl = renderer.getContext() as WebGL2RenderingContext, target = renderer.getRenderTarget(), { ranges, places } = this;
    const used = (renderer.properties.get(material) as { currentProgram: Used }).currentProgram, { program } = used, uniforms = used.getUniforms();
    this.send(renderer, gl, uniforms);
    const layer = target && this.smokeShare > 1 ? this.layerFor(gl, target.width, target.height) : null;
    if (!layer || !target) {
      this.run(renderer, material, () => IN_FRONT);
      return;
    }
    const kept = renderer.properties.get(target) as { __webglFramebuffer: WebGLFramebuffer; __webglMultisampledFramebuffer?: WebGLFramebuffer };
    const main = target.samples > 0 ? kept.__webglMultisampledFramebuffer! : kept.__webglFramebuffer, large = (i: number): boolean => ranges[i * RANGE + 3] > 0;
    if (uniforms.map.before) gl.uniform1i(uniforms.map.before.addr, BEFORE_UNIT);
    const fill = (place: (draw: number) => number | null): void => { layer.fill(renderer, main, program, target.width, target.height, Math.max(2, this.share), () => { this.run(renderer, material, place); }); };
    // The first use takes a while. So it comes with the first particles, where nobody sees
    // it, and not with the first explosion.
    if (!this.warm) fill(() => IN_FRONT);
    this.warm = true;
    placesOf(ranges, places);
    let counted = 0;
    fill(i => {
      if (!large(i)) return null;
      while (counted < places[i]) layer.count(counted++);
      return IN_FRONT;
    });
    this.run(renderer, material, i => !large(i) && places[i] === BEHIND ? IN_FRONT : null);
    Object.assign(material, blendOf(PAINT.plain));
    renderer.state.setMaterial(material, false, 0);
    layer.lay(renderer, program, camera);
    uniforms.setValue(gl, 'scale', layer.scale);
    this.run(renderer, material, i => large(i) || places[i] === BEHIND ? null : places[i]);
  }

  /** Draw the ranges for which `place` is not null: a place in the order of large smoke,
   * which hides a part of them, or that they are in front of all of it. */
  private run(renderer: THREE.WebGLRenderer, material: THREE.ShaderMaterial, place: (draw: number) => number | null): void {
    const { state } = renderer, gl = renderer.getContext() as WebGL2RenderingContext, { ranges } = this;
    const uniforms = (renderer.properties.get(material) as { currentProgram: Used }).currentProgram.getUniforms();
    for (let i = 0; i < ranges.length; i += RANGE) {
      const own = place(i / RANGE);
      if (own === null) continue;
      uniforms.setValue(gl, 'place', own);
      const values = this.looks[ranges[i + 2]];
      for (const name of NUMBER_VALUES) uniforms.setValue(gl, name, values[name]);
      for (const name of PICTURES) {
        const unit = uniforms.map[name]?.cache[0];
        if (unit === undefined) continue;
        const known = renderer.properties.get(values[name]) as { __webglTexture?: WebGLTexture };
        if (!known.__webglTexture) renderer.initTexture(values[name]);
        if (known.__webglTexture) state.bindTexture(gl.TEXTURE_2D, known.__webglTexture, gl.TEXTURE0 + unit);
      }
      Object.assign(material, blendOf(values.paint));
      state.setMaterial(material, false, 0);
      gl.drawElements(gl.TRIANGLES, ranges[i + 1] * 6, gl.UNSIGNED_SHORT, ranges[i] * 12);
      renderer.info.update(ranges[i + 1] * 6, gl.TRIANGLES, 1);
    }
  }

  dispose(): void {
    this.mesh.material.dispose();
    this.mesh.geometry.dispose();
    this.texture.value.dispose();
    this.layer?.dispose();
  }
}
