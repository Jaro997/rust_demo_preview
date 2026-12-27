import * as THREE from 'three';

/** Textures of the game, which a surface can show at a flat angle. */
const textures = new Set<THREE.Texture>();
/** Its number in the WebGL extension for this filter. */
const MAX_ANISOTROPY = 0x84FE;
/** Samples along the long side of a pixel's footprint. */
let samples = 4;

const forget = ({ target }: { target: THREE.Texture }): void => {
  target.removeEventListener('dispose', forget);
  textures.delete(target);
};

/** Give a new texture the filter of the settings, and keep it up to date. */
export function filtered<T extends THREE.Texture>(texture: T): T {
  texture.anisotropy = samples;
  textures.add(texture);
  texture.addEventListener('dispose', forget);
  return texture;
}

/** Change the filter of all these textures. One sample is the cheapest. */
export function setAnisotropy(renderer: THREE.WebGLRenderer, wanted: number): void {
  const next = Math.min(wanted, renderer.capabilities.getMaxAnisotropy());
  if (next === samples) return;
  samples = next;
  const gl = renderer.getContext();
  for (const texture of textures) {
    const { __webglTexture: handle } = renderer.properties.get(texture) as { __webglTexture?: WebGLTexture };
    // The renderer finds the memory of a loaded texture by its filter, so that stays.
    if (!handle) { texture.anisotropy = samples; continue; }
    const target = texture instanceof THREE.CompressedArrayTexture ? (gl as WebGL2RenderingContext).TEXTURE_2D_ARRAY : gl.TEXTURE_2D;
    renderer.state.bindTexture(target, handle);
    gl.texParameterf(target, MAX_ANISOTROPY, samples);
    renderer.state.unbindTexture();
  }
}
