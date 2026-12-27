import * as THREE from 'three';

const VERTEX = /* glsl */`
in vec3 position;
out vec2 at;
void main() {
  at = position.xy * 0.5 + 0.5;
  gl_Position = vec4( position.xy, 0.0, 1.0 );
}
`;

/** A program that fills a texture. */
export function bakeMaterial(fragment: string, uniforms: Record<string, THREE.IUniform> = {}): THREE.RawShaderMaterial {
  return new THREE.RawShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: VERTEX,
    fragmentShader: `precision highp float;\nprecision highp int;\nprecision highp sampler2D;\nin vec2 at;\n${fragment}`,
    uniforms,
    blending: THREE.NoBlending,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });
}

/** Settings of a baked texture that repeats and is seen from any distance. */
export const BAKED = {
  depthBuffer: false,
  generateMipmaps: true,
  wrapS: THREE.RepeatWrapping,
  wrapT: THREE.RepeatWrapping,
  magFilter: THREE.LinearFilter,
  minFilter: THREE.LinearMipmapLinearFilter,
  anisotropy: 8,
} satisfies THREE.RenderTargetOptions;

/** Draws shaders into textures between two frames of the viewer. */
export class TextureBaker {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.OrthographicCamera();
  private readonly quad: THREE.Mesh<THREE.BufferGeometry, THREE.Material>;

  constructor(renderer: THREE.WebGLRenderer) {
    this.renderer = renderer;
    const triangle = new THREE.BufferGeometry();
    triangle.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
    this.quad = new THREE.Mesh(triangle);
    this.quad.frustumCulled = false;
    this.scene.add(this.quad);
  }

  /** Build the programs without holding up the page. */
  async compile(materials: readonly THREE.Material[]): Promise<void> {
    const scene = new THREE.Scene();
    for (const material of materials) scene.add(new THREE.Mesh(this.quad.geometry, material));
    await this.renderer.compileAsync(scene, this.camera);
  }

  /** Draw one layer of a target. The smaller mips follow only when asked, since they
   * are made for all layers at once. */
  draw(material: THREE.Material, target: THREE.WebGLRenderTarget, layer = 0, mipmaps = true): void {
    this.quad.material = material;
    this.quad.visible = true;
    this.into(target, layer, mipmaps, () => {});
  }

  /** Fill one layer of a target with one linear value, without a program. */
  fill(value: readonly number[], target: THREE.WebGLRenderTarget, layer = 0, mipmaps = true): void {
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    this.quad.visible = false;
    this.into(target, layer, mipmaps, () => {
      this.renderer.state.buffers.color.setMask(true);
      gl.clearBufferfv(gl.COLOR, 0, [...value]);
    });
  }

  private into(target: THREE.WebGLRenderTarget, layer: number, mipmaps: boolean, prepare: () => void): void {
    const { renderer } = this;
    const before = renderer.getRenderTarget();
    const face = renderer.getActiveCubeFace();
    const level = renderer.getActiveMipmapLevel();
    const { autoClear } = renderer;
    const { texture } = target;
    const wanted = texture.generateMipmaps;
    // The first use of a target makes its storage, which needs all mips.
    renderer.initRenderTarget(target);
    texture.generateMipmaps = wanted && mipmaps;
    try {
      renderer.autoClear = false;
      renderer.setRenderTarget(target, layer);
      prepare();
      // This also makes the mips.
      renderer.render(this.scene, this.camera);
    } finally {
      texture.generateMipmaps = wanted;
      renderer.autoClear = autoClear;
      renderer.setRenderTarget(before, face, level);
    }
  }

  dispose(): void {
    this.quad.geometry.dispose();
  }
}
