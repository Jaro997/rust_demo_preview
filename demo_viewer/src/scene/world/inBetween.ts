// Pictures between the real ones. The last two real pictures stay on the graphics card with
// their depth. From them and from the ways of what moves comes the picture in the middle.

import * as THREE from 'three';
import type { CullView } from '../cullView.ts';
import type { DrawPool } from '../drawPool.ts';
import { between, goesOn, type Shot } from './middle.ts';
import { KEEP_DEPTH, KEEP_FRONT, MIDDLE, SPREAD, TILE, TILES, WIDE_TILES } from './middleShaders.ts';
import { Movers, type Bodies } from './movers.ts';
import { bakeMaterial, TextureBaker } from './textureBaker.ts';

/** Share of the way from one real picture to the next. */
const HALF = 0.5;

/** A real picture that is finished. */
interface Kept extends Shot {
  readonly colors: THREE.WebGLRenderTarget;
  /** Metres from the camera, and less than zero for what is fixed to it. */
  readonly depths: THREE.WebGLRenderTarget;
  /** The ways of what moves since the picture before, in halves of the picture. */
  readonly moves: THREE.WebGLRenderTarget;
  moving: boolean;
  readonly tiles: THREE.WebGLRenderTarget;
}

function target(type: THREE.TextureDataType, format: THREE.PixelFormat, filter: THREE.MagnificationTextureFilter = THREE.NearestFilter): THREE.WebGLRenderTarget {
  return new THREE.WebGLRenderTarget(1, 1, { type, format, minFilter: filter as THREE.MinificationTextureFilter, magFilter: filter, depthBuffer: false, generateMipmaps: false });
}

function kept(): Kept {
  const colors = target(THREE.UnsignedByteType, THREE.RGBAFormat, THREE.LinearFilter);
  // Stored and read as they are written.
  colors.texture.internalFormat = 'RGBA8';
  return {
    colors, depths: target(THREE.FloatType, THREE.RedFormat), moves: target(THREE.HalfFloatType, THREE.RGFormat), moving: false,
    tiles: target(THREE.HalfFloatType, THREE.RGBAFormat), camera: new THREE.PerspectiveCamera(), ms: 0, cut: -1,
  };
}

/** Two numbers of the lens, and how the depth is stored. */
function depthLens({ projectionMatrix: { elements } }: THREE.Camera, reversed: boolean, out: THREE.Vector4): void {
  out.set(elements[14], elements[10], reversed ? 1 : 2, reversed ? 0 : -1);
}

export class InBetween {
  /** The camera of the picture in the middle. */
  readonly camera = new THREE.PerspectiveCamera();
  /** The programs are there. */
  ready = false;
  private asked = false;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly baker: TextureBaker;
  private readonly movers: Movers;
  private before = kept();
  private after = kept();
  /** Coarse depths before those around them count. */
  private readonly tiles = target(THREE.HalfFloatType, THREE.RGBAFormat);
  /** Ways as they are drawn. */
  private readonly rough = target(THREE.HalfFloatType, THREE.RGFormat);
  private readonly keepDepth = bakeMaterial(KEEP_DEPTH, { depths: { value: null }, depthLens: { value: new THREE.Vector4() } });
  private readonly keepFront = bakeMaterial(KEEP_FRONT, { depths: { value: null }, depthLens: { value: new THREE.Vector4() }, fixedToCamera: { value: true } });
  private readonly coarse = bakeMaterial(TILES, { depths: { value: null }, moves: { value: null }, moving: { value: false } });
  private readonly wide = bakeMaterial(WIDE_TILES, { tiles: { value: this.tiles.texture } });
  private readonly spread = bakeMaterial(SPREAD, { depths: { value: null }, moves: { value: this.rough.texture }, tiles: { value: null } });
  private readonly mix: THREE.RawShaderMaterial;

  constructor(renderer: THREE.WebGLRenderer, scene: THREE.Scene, pool: DrawPool) {
    this.renderer = renderer;
    this.baker = new TextureBaker(renderer);
    this.movers = new Movers(renderer, scene, pool);
    const textures = ['colors', 'depths', 'moves', 'tiles'].flatMap(name => [0, 1].map(i => [`${name}${i}`, { value: null }] as const));
    this.mix = bakeMaterial(MIDDLE, {
      ...Object.fromEntries(textures), to0: { value: new THREE.Matrix4() }, to1: { value: new THREE.Matrix4() }, moving0: { value: false }, moving1: { value: false },
      lens: { value: new THREE.Vector2() }, lens0: { value: new THREE.Vector2() }, lens1: { value: new THREE.Vector2() },
    });
  }

  /** Build the programs without holding up the page. */
  prepare(bodies: Bodies | undefined): void {
    if (this.asked) return;
    this.asked = true;
    const { renderer } = this, last = renderer.getRenderTarget();
    renderer.setRenderTarget(this.rough);
    const programs = [this.baker.compile([this.keepDepth, this.keepFront, this.coarse, this.wide, this.spread, this.mix]), this.movers.compile(this.camera, bodies)];
    renderer.setRenderTarget(last);
    void Promise.all(programs).then(() => { this.ready = true; });
  }

  /** Whether this graphics card can do it. */
  static supported(renderer: THREE.WebGLRenderer): boolean { return renderer.extensions.has('EXT_color_buffer_float'); }

  /** The newest real picture. */
  get last(): { readonly colors: THREE.WebGLRenderTarget; readonly depths: THREE.Texture; readonly camera: THREE.PerspectiveCamera } {
    const { colors, depths, camera } = this.after;
    return { colors, depths: depths.texture, camera };
  }

  /** There is a picture between the last two. */
  get joined(): boolean { return goesOn(this.before, this.after); }

  /** Keep the world of a new picture. The older one of the two makes room. */
  begin(depths: THREE.Texture, { camera, ms, cut }: Shot, width: number, height: number): void {
    [this.before, this.after] = [this.after, this.before];
    const { after, keepDepth } = this;
    after.camera.copy(camera, false);
    after.ms = ms;
    after.cut = cut;
    if (after.colors.width !== width || after.colors.height !== height) for (const one of [after.colors, after.depths, after.moves, this.rough]) one.setSize(width, height);
    keepDepth.uniforms.depths.value = depths;
    depthLens(camera, this.reversed, keepDepth.uniforms.depthLens.value as THREE.Vector4);
    this.baker.draw(keepDepth, after.depths);
  }

  private get reversed(): boolean { return this.renderer.state.buffers.depth.getReversed(); }

  /** Keep what stands in front of the world. */
  front(depths: THREE.Texture, camera: THREE.Camera, fixed: boolean): void {
    const { keepFront, after } = this;
    keepFront.uniforms.depths.value = depths;
    keepFront.uniforms.fixedToCamera.value = fixed;
    depthLens(camera, this.reversed, keepFront.uniforms.depthLens.value as THREE.Vector4);
    this.baker.draw(keepFront, after.depths);
  }

  /** Everything of the picture is there: find what has moved. */
  end(view: CullView, bodies: Bodies | undefined): void {
    const { renderer, before, after, coarse, wide, tiles, rough, spread } = this;
    const last = renderer.getRenderTarget(), { autoClear } = renderer;
    renderer.autoClear = false;
    this.baker.fill([0, 0, 0, 0], rough);
    after.moving = this.joined && this.movers.draw(rough, after.depths.texture, after.camera, before.camera, view, bodies);
    renderer.autoClear = autoClear;
    renderer.setRenderTarget(last);
    const across = Math.ceil(after.colors.width / TILE), down = Math.ceil(after.colors.height / TILE);
    tiles.setSize(across, down);
    after.tiles.setSize(across, down);
    coarse.uniforms.depths.value = after.depths.texture;
    coarse.uniforms.moves.value = rough.texture;
    coarse.uniforms.moving.value = after.moving;
    this.baker.draw(coarse, tiles);
    this.baker.draw(wide, after.tiles);
    if (after.moving) {
      spread.uniforms.depths.value = after.depths.texture;
      spread.uniforms.tiles.value = after.tiles.texture;
      this.baker.draw(spread, after.moves);
    }
    this.movers.remember(bodies);
  }

  /** The program for the picture in the middle of the last two, ready to draw. */
  middle(): THREE.RawShaderMaterial {
    const { before, after, camera, mix: { uniforms } } = this;
    between(before.camera, after.camera, HALF, camera);
    const lens = (name: string, { projectionMatrix: { elements } }: THREE.Camera): void => { (uniforms[name].value as THREE.Vector2).set(elements[0], elements[5]); };
    lens('lens', camera);
    [before, after].forEach((one, i) => {
      for (const name of ['colors', 'depths', 'moves', 'tiles'] as const) uniforms[`${name}${i}`].value = one[name].texture;
      uniforms[`moving${i}`].value = one.moving;
      (uniforms[`to${i}`].value as THREE.Matrix4).multiplyMatrices(one.camera.matrixWorldInverse, camera.matrixWorld);
      lens(`lens${i}`, one.camera);
    });
    return this.mix;
  }

  dispose(): void {
    for (const { colors, depths, moves, tiles } of [this.before, this.after]) for (const one of [colors, depths, moves, tiles]) one.dispose();
    for (const one of [this.tiles, this.rough, this.spread, this.keepDepth, this.keepFront, this.coarse, this.wide, this.mix, this.movers, this.baker]) one.dispose();
  }
}
