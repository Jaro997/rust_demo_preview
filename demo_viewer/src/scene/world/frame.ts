import * as THREE from 'three';
import type { InBetween } from './inBetween.ts';
import type { Shot } from './middle.ts';
import { COPY, ENLARGE, SHARPEN, SMOOTH, STRETCH } from './pictureShaders.ts';

/** Samples of each pixel until the settings are known. */
const SAMPLES = 4;

const VERTEX = 'varying vec2 vUv;\nvoid main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4( position.xy, 0.0, 1.0 ); }';

/** How a finished picture gets to the window. */
export interface Finish {
  /** Smooth the edges in the picture itself, which costs less than samples. */
  readonly smooth: boolean;
  /** Keep edges sharp when the picture has fewer pixels than the window. */
  readonly careful: boolean;
  /** From 0 to 1. */
  readonly sharpen: number;
}
type Step = 'copy' | 'stretch' | 'enlarge' | 'sharpen' | 'smooth';

/** The passes from the picture to the window. `ratio` is its size against the window. */
export function finishSteps({ smooth, careful, sharpen }: Finish, ratio: number): Step[] {
  const steps: Step[] = smooth ? ['smooth'] : [];
  if (ratio !== 1) steps.push(ratio < 1 && careful ? 'enlarge' : 'stretch');
  if (sharpen > 0) steps.push('sharpen');
  return steps.length ? steps : ['copy'];
}

/** What a camera sees in front of the world. `fixed` things go with the camera. */
export interface Layer { readonly front: Front; readonly camera: THREE.Camera; readonly fixed: boolean }

/** Things that show in front of the whole world, whatever stands between. */
export class Front {
  readonly scene = new THREE.Scene();
  private readonly world: THREE.Scene;

  constructor(world: THREE.Scene) {
    this.world = world;
    this.scene.matrixAutoUpdate = false;
  }

  /** Draw exactly these, in the light of the world. They need no other parent. */
  fill(roots: readonly THREE.Object3D[]): void {
    const { scene, world } = this;
    // With the same lights and haze the materials keep their shaders.
    scene.fog = world.fog;
    scene.environment = world.environment;
    scene.children = roots.length === 0 ? [] : [...world.children.filter(object => object instanceof THREE.Light), ...roots];
  }

  get empty(): boolean { return this.scene.children.length === 0; }
}

/** The picture before it goes to the canvas. A canvas has depth steps of half a metre
 * at one kilometre, where shores and rocks would flicker. This target has a depth in
 * floating point, which together with the reversed depth of the renderer stays exact
 * up to the horizon. */
export class Frame {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly target: THREE.WebGLRenderTarget;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.OrthographicCamera();
  private readonly quad: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private readonly materials: Readonly<Record<Step, THREE.ShaderMaterial>>;
  /** Between two steps: with the size of the picture, and with that of the window. */
  private readonly between: Readonly<Record<'own' | 'window', THREE.WebGLRenderTarget>>;
  private readonly window = new THREE.Vector2(1, 1);
  private finish: Finish = { smooth: false, careful: true, sharpen: 0 };
  private steps: readonly Step[] = ['copy'];

  constructor(renderer: THREE.WebGLRenderer) {
    this.renderer = renderer;
    const depthTexture = new THREE.DepthTexture(1, 1, THREE.FloatType);
    this.target = new THREE.WebGLRenderTarget(1, 1, {
      samples: SAMPLES, depthTexture, resolveDepthBuffer: false, generateMipmaps: false,
      minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, colorSpace: THREE.SRGBColorSpace,
    });
    // Stored and read as they are written.
    this.target.texture.internalFormat = 'RGBA8';
    // The materials write the final colours into it, as they do for the canvas: blended
    // surfaces and exact label colours stay what they are.
    (this.target as THREE.WebGLRenderTarget & { isXRRenderTarget: boolean }).isXRRenderTarget = true;
    const triangle = new THREE.BufferGeometry();
    triangle.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
    const size = { value: this.window }, amount = { value: 0 }, pixel = { value: new THREE.Vector2() };
    const material = (name: Step, fragmentShader: string): THREE.ShaderMaterial => {
      const picture: THREE.IUniform<THREE.Texture | null> = { value: null };
      return new THREE.ShaderMaterial({
        name, vertexShader: VERTEX, fragmentShader, uniforms: { picture, tDiffuse: picture, size, amount, resolution: pixel },
        depthTest: false, depthWrite: false, toneMapped: false, blending: THREE.NoBlending,
      });
    };
    this.materials = {
      copy: material('copy', COPY), stretch: material('stretch', STRETCH), enlarge: material('enlarge', ENLARGE),
      sharpen: material('sharpen', SHARPEN), smooth: material('smooth', SMOOTH),
    };
    const step = (): THREE.WebGLRenderTarget => {
      const target = new THREE.WebGLRenderTarget(1, 1, { depthBuffer: false, generateMipmaps: false });
      target.texture.internalFormat = 'RGBA8';
      return target;
    };
    this.between = { own: step(), window: step() };
    this.quad = new THREE.Mesh(triangle, this.materials.copy);
    this.quad.frustumCulled = false;
    this.scene.add(this.quad);
  }

  /** The size of the window and of the picture for it, in pixels. */
  setSize(window: { readonly width: number; readonly height: number }, width: number, height: number): void {
    this.window.set(window.width, window.height);
    this.target.setSize(width, height);
    this.between.own.setSize(width, height);
    this.between.window.setSize(window.width, window.height);
    (this.materials.smooth.uniforms.resolution.value as THREE.Vector2).set(1 / width, 1 / height);
    this.plan();
  }

  setFinish(finish: Finish): void {
    this.finish = finish;
    this.materials.sharpen.uniforms.amount.value = finish.sharpen;
    this.plan();
  }

  private plan(): void {
    const steps = finishSteps(this.finish, this.target.width / this.window.x);
    if (steps.join() === this.steps.join()) return;
    this.steps = steps;
    // What no step uses gives its memory back.
    for (const target of Object.values(this.between)) target.dispose();
  }

  /** The last steps change the look of text, so that belongs on top of them. */
  get changesText(): boolean { return this.steps[0] !== 'copy'; }

  /** Edges without steps cost memory and time. Zero samples leave the steps. */
  setSamples(wanted: number): void {
    const samples = Math.min(wanted, this.renderer.capabilities.maxSamples);
    if (this.target.samples === samples) return;
    this.target.samples = samples;
    // The next picture makes the target anew.
    this.target.dispose();
  }

  /** Run something that depends on where the picture goes, such as building shaders. */
  into<T>(work: () => T): T {
    const before = this.renderer.getRenderTarget();
    this.renderer.setRenderTarget(this.target);
    try {
      return work();
    } finally {
      this.renderer.setRenderTarget(before);
    }
  }

  /** Draw the world, and then each of the others in front of it. `signs` go on top of the
   * finished picture, with all pixels of the window. */
  render(scene: THREE.Scene, camera: THREE.Camera, fronts: readonly Layer[] = [], signs?: THREE.Scene): void {
    this.into(() => {
      this.renderer.render(scene, camera);
      this.renderFronts(fronts);
    });
    this.pass(this.target, this.steps);
    if (signs) this.sign(signs, camera);
  }

  private renderFronts(fronts: readonly Layer[], done?: (layer: Layer) => void): void {
    const { renderer } = this, { autoClear } = renderer;
    renderer.autoClear = false;
    try {
      for (const layer of fronts) {
        if (layer.front.empty) continue;
        renderer.clearDepth();
        renderer.render(layer.front.scene, layer.camera);
        done?.(layer);
      }
    } finally {
      renderer.autoClear = autoClear;
    }
  }

  /** Draw on top of the picture in the window. */
  sign(signs: THREE.Scene, camera: THREE.Camera): void {
    const { renderer } = this, { autoClear } = renderer;
    renderer.autoClear = false;
    renderer.render(signs, camera);
    renderer.autoClear = autoClear;
  }

  /** Bring a picture to the window. */
  private pass(from: THREE.WebGLRenderTarget, steps: readonly Step[]): void {
    for (const [index, step] of steps.entries()) {
      const to = index === steps.length - 1 ? null : this.between[step === 'smooth' ? 'own' : 'window'];
      this.fill(this.takes(step, from), to);
      if (to) from = to;
    }
  }

  private takes(step: Step, from: THREE.WebGLRenderTarget): THREE.ShaderMaterial {
    const material = this.materials[step];
    material.uniforms.picture.value = from.texture;
    return material;
  }

  private fill(material: THREE.ShaderMaterial, to: THREE.WebGLRenderTarget | null): void {
    this.quad.material = material;
    this.renderer.setRenderTarget(to);
    this.renderer.render(this.scene, this.camera);
  }

  /** Draw the first things of a picture that `keep` completes. */
  begin(scene: THREE.Scene, camera: THREE.Camera): void { this.into(() => { this.renderer.render(scene, camera); }); }

  /** The same as `render` for a picture that `begin` has begun. It goes to `kept` and not to the
   * window yet. */
  keep(kept: InBetween, shot: Shot, scene: THREE.Scene, fronts: readonly Layer[]): void {
    const { target, renderer } = this, depths = target.depthTexture!, { autoClear } = renderer, { background } = scene;
    target.resolveDepthBuffer = true;
    this.into(() => {
      renderer.autoClear = false;
      // A colour would clear the picture.
      scene.background = null;
      renderer.render(scene, shot.camera);
      scene.background = background;
      renderer.autoClear = autoClear;
      kept.begin(depths, shot, target.width, target.height);
      this.renderFronts(fronts, ({ camera, fixed }) => { kept.front(depths, camera, fixed); });
    });
    target.resolveDepthBuffer = false;
    this.fill(this.takes(this.finish.smooth ? 'smooth' : 'copy', target), kept.last.colors);
  }

  /** Show the last picture of `kept`, or the one before it that nobody has drawn. */
  show(kept: InBetween, middle: boolean): void {
    // The size may have changed since that picture.
    const steps = finishSteps(this.finish, kept.last.colors.width / this.window.x).filter(step => step !== 'smooth' && step !== 'copy');
    if (!middle) this.pass(kept.last.colors, steps.length ? steps : ['copy']);
    else {
      this.fill(kept.middle(), steps.length ? this.between.own : null);
      this.pass(this.between.own, steps);
    }
  }

  dispose(): void {
    this.target.depthTexture?.dispose();
    this.target.dispose();
    for (const target of Object.values(this.between)) target.dispose();
    this.quad.geometry.dispose();
    for (const material of Object.values(this.materials)) material.dispose();
  }
}
