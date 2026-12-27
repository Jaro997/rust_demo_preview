import * as THREE from 'three';
import { SHEET_SHADERS } from './builtinShaders.ts';
import { BAKED, TextureBaker, bakeMaterial } from './textureBaker.ts';

/** Metres of the sky's plane, and of its shadows, that one repeat of the clouds covers. */
export const CLOUD_METRES = 7600;

/** Slopes of small waves, from the first two channels of the noise. */
const WAVES = /* glsl */`
uniform sampler2D noiseMap;
out vec4 outColor;
float height( ivec2 p ) {
  ivec2 side = textureSize( noiseMap, 0 );
  vec4 n = texelFetch( noiseMap, ( p + side ) % side, 0 );
  return n.b + 0.7 * n.a;
}
void main() {
  ivec2 p = ivec2( gl_FragCoord.xy );
  outColor = vec4( height( p + ivec2( 1, 0 ) ) - height( p - ivec2( 1, 0 ) ), height( p + ivec2( 0, 1 ) ) - height( p - ivec2( 0, 1 ) ), 0.0, 1.0 );
}
`;

/** Noise for clouds and large patches, and the waves of water. Both repeat. */
export interface AirTextures {
  /** Four kinds of noise from about -0.8 to 0.8: large clouds, small ones, waves, patches. */
  readonly noise: THREE.IUniform<THREE.Texture>;
  readonly waves: THREE.IUniform<THREE.Texture>;
  dispose(): void;
}

export function bakeAirTextures(renderer: THREE.WebGLRenderer): AirTextures {
  const settings = { ...BAKED, type: THREE.HalfFloatType };
  const noise = new THREE.WebGLRenderTarget(1024, 1024, settings);
  const waves = new THREE.WebGLRenderTarget(1024, 1024, { ...settings, format: THREE.RGFormat });
  const baker = new TextureBaker(renderer);
  const cloud = bakeMaterial(SHEET_SHADERS.cloud, {
    periodsX: { value: new THREE.Vector4(3, 9, 24, 40) }, periodsY: { value: new THREE.Vector4(3, 8, 24, 34) },
    seed: { value: 77 }, octaves: { value: 6 }, one: { value: 1 }, warp: { value: 0 }, shear: { value: 0 },
    shape: { value: new THREE.Vector3() }, amount: { value: 1 }, warpMap: { value: null },
  });
  const slopes = bakeMaterial(WAVES, { noiseMap: { value: noise.texture } });
  const bake = (): void => { baker.draw(cloud, noise); baker.draw(slopes, waves); };
  bake();
  const canvas = renderer.domElement;
  canvas.addEventListener('webglcontextrestored', bake);
  return {
    noise: { value: noise.texture },
    waves: { value: waves.texture },
    dispose: () => {
      canvas.removeEventListener('webglcontextrestored', bake);
      for (const item of [noise, waves, cloud, slopes, baker]) item.dispose();
    },
  };
}

/** `cloudCover( place )` is 0 for blue sky and 1 for the thick middle of a cloud. */
export const CLOUD_GLSL = /* glsl */`
uniform sampler2D airNoise;
float cloudCover( vec2 place, float level ) {
  vec2 uv = place / ${CLOUD_METRES.toFixed(1)};
  float large = textureLod( airNoise, uv, level ).r;
  float small = textureLod( airNoise, uv * 2.3 + 0.37, level + 1.0 ).g;
  return smoothstep( 0.06, 0.62, large + 0.28 * small );
}
`;
