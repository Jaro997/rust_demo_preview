import * as THREE from 'three';
import { BLOCKS, parseLocalTexture, type LocalTexture } from '../localFiles.ts';
import { localTexture, supportsLocalTextures } from '../localMaterial.ts';
import { filtered } from '../textureFilter.ts';
import { bakeBuiltin } from './builtinTextures.ts';
import { BAKED, TextureBaker, bakeMaterial } from './textureBaker.ts';
import type { Vec3 } from '../../replay/types.ts';

/** The pictures of the ground and the road. */
export interface GroundTextures {
  readonly source: 'game' | 'builtin';
  /** For `groundAlbedo`. This and `normal` are the same texture, see {@link GROUND_GLSL}. */
  readonly albedo: THREE.Texture;
  /** For `groundSurface`. */
  readonly normal: THREE.Texture;
  /** u runs across the road from edge to edge, v along it. One repeat is twice as long as wide. */
  readonly roadAlbedo: THREE.Texture;
  readonly roadNormal: THREE.Texture;
  /** Functions that read the textures. The text is the same for every source, so another
   * source needs no new program. */
  readonly glsl: string;
  /** Settles when the picture is complete, which then has to be drawn again. Until
   * then the textures show their mean colours. */
  readonly ready: Promise<void>;
  dispose(): void;
}

/** What the game paints over a layer in a biome, such as snow on the grass. */
export interface GroundOverlay {
  readonly color: Vec3;
  readonly opacity: number;
  readonly smoothness: number;
  /** Factor for the normals below it. */
  readonly normal: number;
  /** The overlay covers `clamp(pow(height + factor, falloff), 0, 1) * opacity`. The
   * formula is inferred: it fits all values, but the game does not show its own. */
  readonly factor: number;
  readonly falloff: number;
}

type PerBiome<T> = readonly [arid: T, temperate: T, tundra: T, arctic: T, jungle: T];

/** How the game uses a layer. */
export interface GroundLayerLook {
  /** Metres per repeat. */
  readonly tiling: number;
  /** Against visible repeats the picture is mixed with itself at `uvMix` times the
   * frequency, from `uvMixStart` metres on, fully after `uvMixDistance` more. */
  readonly uvMix: number;
  readonly uvMixStart: number;
  readonly uvMixDistance: number;
  readonly normalStrength: number;
  /** Factors for the colour, linear. */
  readonly tint: PerBiome<Vec3>;
  readonly overlay: PerBiome<GroundOverlay | null>;
}

/** Close to the game's `Terrain4.asset`, with its colours in linear light. Its overlays
 * are weaker here or left out where they would hide the ground: how the game limits
 * them is not known. */
export const GROUND_LAYERS: readonly GroundLayerLook[] = [
  // dirt
  {
    tiling: 4.5, uvMix: 0.33, uvMixStart: 5, uvMixDistance: 100, normalStrength: 1,
    tint: [[0.604, 0.566, 0.476], [0.448, 0.426, 0.393], [0.559, 0.507, 0.507], [0.454, 0.506, 0.515], [0.448, 0.426, 0.393]],
    overlay: [
      null,
      null,
      null,
      { color: [0.933, 0.969, 1], opacity: 1, smoothness: 0.6, normal: 0.282, factor: 0.64, falloff: 6.1 },
      null,
    ],
  },
  // snow
  {
    tiling: 6, uvMix: 0.05, uvMixStart: 15, uvMixDistance: 50, normalStrength: 1,
    tint: [[0.737, 0.794, 0.848], [0.737, 0.794, 0.848], [0.737, 0.794, 0.848], [0.737, 0.794, 0.848], [0.737, 0.794, 0.848]],
    overlay: [null, null, null, null, null],
  },
  // sand
  {
    tiling: 4.5, uvMix: 0.1, uvMixStart: 5, uvMixDistance: 50, normalStrength: 1,
    tint: [[0.462, 0.385, 0.29], [0.392, 0.378, 0.326], [0.214, 0.205, 0.171], [0.244, 0.293, 0.306], [0.392, 0.378, 0.326]],
    overlay: [null, null, null, null, null],
  },
  // rock
  {
    tiling: 10, uvMix: 0.125, uvMixStart: 10, uvMixDistance: 50, normalStrength: 1,
    tint: [[0.692, 0.533, 0.336], [0.381, 0.335, 0.281], [0.38, 0.324, 0.235], [0.363, 0.395, 0.406], [0.381, 0.335, 0.281]],
    overlay: [
      { color: [0.523, 0.482, 0.411], opacity: 0.4, smoothness: 0, normal: 0.5, factor: 0.5, falloff: 16 },
      null,
      null,
      { color: [0.737, 0.811, 0.89], opacity: 1, smoothness: 0.4, normal: 0.25, factor: 0.6, falloff: 20 },
      null,
    ],
  },
  // grass
  {
    tiling: 4, uvMix: 0.1, uvMixStart: 10, uvMixDistance: 150, normalStrength: 1,
    tint: [[0.507, 0.489, 0.301], [0.205, 0.252, 0.112], [0.285, 0.278, 0.13], [0.536, 0.613, 0.68], [0.205, 0.252, 0.112]],
    overlay: [
      { color: [0.479, 0.414, 0.332], opacity: 0.18, smoothness: 0.1, normal: 1, factor: 0.75, falloff: 10 },
      null,
      null,
      { color: [0.773, 0.882, 1], opacity: 1, smoothness: 0.6, normal: 0, factor: 0.66, falloff: 8 },
      null,
    ],
  },
  // forest
  {
    tiling: 3.5, uvMix: 0.2, uvMixStart: 5, uvMixDistance: 150, normalStrength: 1,
    tint: [[0.604, 0.487, 0.296], [0.42, 0.42, 0.258], [0.285, 0.24, 0.125], [0.694, 0.686, 0.578], [0.3, 0.215, 0.13]],
    overlay: [
      { color: [0.448, 0.395, 0.312], opacity: 0.18, smoothness: 0, normal: 1, factor: 0.5, falloff: 16 },
      null,
      null,
      { color: [0.787, 0.876, 1], opacity: 1, smoothness: 0.5, normal: 0.5, factor: 0.3, falloff: 6 },
      null,
    ],
  },
  // stones
  {
    tiling: 10, uvMix: 0.75, uvMixStart: 5, uvMixDistance: 200, normalStrength: 1,
    tint: [[0.694, 0.497, 0.295], [0.477, 0.424, 0.324], [0.448, 0.379, 0.276], [0.272, 0.3, 0.319], [0.477, 0.424, 0.324]],
    overlay: [
      null,
      null,
      null,
      { color: [0.848, 0.913, 1], opacity: 0.804, smoothness: 0, normal: 0.5, factor: 0.4, falloff: 16 },
      null,
    ],
  },
  // gravel
  {
    tiling: 5, uvMix: 0.25, uvMixStart: 5, uvMixDistance: 75, normalStrength: 1,
    tint: [[0.692, 0.51, 0.364], [0.367, 0.341, 0.312], [0.319, 0.29, 0.251], [0.38, 0.38, 0.38], [0.367, 0.341, 0.312]],
    overlay: [
      { color: [0.099, 0.075, 0.055], opacity: 1, smoothness: 0, normal: 1, factor: 0.1, falloff: 4 },
      null,
      null,
      { color: [0.848, 0.948, 1], opacity: 0.42, smoothness: 0.6, normal: 1, factor: 2, falloff: 24 },
      null,
    ],
  },
];

/** One array holds everything, as the game packs it: layers 0 to 7 have the colour and
 * the normal's x in alpha, layers 8 to 15 have smoothness, height, occlusion, and the
 * normal's y. All but alpha is stored as sRGB. `groundSample` reads each texel once,
 * the other two functions are for one half of the result. */
export const GROUND_GLSL = /* glsl */`
const float GROUND_FLAT = 254.0 / 255.0;
void groundSample( sampler2DArray t, float layer, vec2 uv, vec2 dx, vec2 dy, out vec4 albedoHeight, out vec4 surface ) {
  vec4 a = textureGrad( t, vec3( uv, layer ), dx, dy );
  vec4 b = textureGrad( t, vec3( uv, layer + 8.0 ), dx, dy );
  albedoHeight = vec4( a.rgb, b.g );
  surface = vec4( a.a * 2.0 - GROUND_FLAT, b.a * 2.0 - GROUND_FLAT, b.r, b.b );
}
vec4 groundAlbedo( sampler2DArray t, float layer, vec2 uv, vec2 dx, vec2 dy ) {
  return vec4( textureGrad( t, vec3( uv, layer ), dx, dy ).rgb, textureGrad( t, vec3( uv, layer + 8.0 ), dx, dy ).g );
}
vec4 groundSurface( sampler2DArray t, float layer, vec2 uv, vec2 dx, vec2 dy ) {
  vec4 b = textureGrad( t, vec3( uv, layer + 8.0 ), dx, dy );
  return vec4( textureGrad( t, vec3( uv, layer ), dx, dy ).a * 2.0 - GROUND_FLAT, b.a * 2.0 - GROUND_FLAT, b.r, b.b );
}
vec4 roadAlbedo( sampler2D t, vec2 uv ) { return texture( t, uv ); }
vec4 roadSurface( sampler2D t, vec2 uv ) {
  vec4 s = texture( t, uv );
  return vec4( s.xy * 2.0 - GROUND_FLAT, s.zw );
}
`;

/** Longer side of a layer, in texels, at the usual size of the textures. */
const LAYER_LIMIT = 1024;
const ROAD_LIMIT = 2048;
const LAYERS = GROUND_LAYERS.length * 2;
const MAX_BYTES = 96 * 1024 * 1024;

/** Puts the game's three textures of the road's surface into one. The cracks are
 * the places without smoothness. */
const ROAD_SURFACE = /* glsl */`
uniform sampler2D normalMap;
uniform sampler2D smoothnessMap;
out vec4 outColor;
void main() {
  float smoothness = texture( smoothnessMap, at ).r;
  outColor = vec4( texture( normalMap, at ).rg, smoothness, mix( 0.7, 1.0, smoothstep( 0.0, 0.2, smoothness ) ) );
}
`;

/** The game's own pictures are not needed for these: they are made at once and gain
 * their details within some frames. */
export function builtinGroundTextures(renderer: THREE.WebGLRenderer): GroundTextures {
  const { layers, roadAlbedo, roadNormal, ready, dispose } = bakeBuiltin(renderer);
  return { source: 'builtin', albedo: layers, normal: layers, roadAlbedo, roadNormal, glsl: GROUND_GLSL, ready, dispose };
}

const frame = (signal: AbortSignal): Promise<void> => new Promise((resolve, reject) => {
  setTimeout(() => {
    if (signal.aborted) reject(signal.reason as Error);
    else resolve();
  }, 8);
});

/** Load one file of the ground, or null when the server has no game. */
async function groundFile(name: string, limit: number, signal: AbortSignal): Promise<LocalTexture | null> {
  try {
    const response = await fetch(new URL(`local/ground/${name}?limit=${limit}`, document.baseURI), { signal });
    // The launcher always names the length, and another server has no such file.
    const length = Number(response.headers.get('Content-Length'));
    if (!response.ok || !(length > 0 && length <= MAX_BYTES)) {
      await response.body?.cancel();
      return null;
    }
    return parseLocalTexture(await response.arrayBuffer());
  } catch (error) {
    if (signal.aborted) throw error;
    return null;
  }
}

/** A texture array of the game's blocks. */
export function layeredTexture({ format, srgb, layers, mips }: LocalTexture): THREE.CompressedArrayTexture {
  if (format !== BLOCKS.BC3 || layers !== LAYERS) throw new Error('unknown ground textures');
  const [{ width, height }] = mips;
  const texture = new THREE.CompressedArrayTexture([...mips] as unknown as THREE.CompressedTextureMipmap[], width, height, layers, THREE.RGBA_S3TC_DXT5_Format);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  return filtered(texture);
}

/** Pictures of the game's water: two normal maps for the waves, and a net of foam. */
export interface WaterTextures {
  readonly waves: THREE.Texture;
  readonly swell: THREE.Texture;
  readonly foam: THREE.Texture;
}
const WATER_LIMIT = 512;

/** Load the water of the installed game. Null without a game or without support for its
 * formats. `share` is the size of the pictures against the usual one. */
export async function loadWaterTextures(renderer: THREE.WebGLRenderer, signal: AbortSignal, share: number): Promise<WaterTextures | null> {
  if (!supportsLocalTextures(renderer)) return null;
  const files = await Promise.all(['water-waves', 'water-swell', 'water-foam'].map(name => groundFile(name, WATER_LIMIT * share, signal)));
  if (files.some(file => file === null)) return null;
  const [waves, swell, foam] = (files as LocalTexture[]).map(file => localTexture(file));
  return { waves, swell, foam };
}

/** Load the pictures of the installed game. Null without a game, without support for
 * its formats, or without the local server. `share` is their size against the usual one. */
export async function loadGroundTextures(renderer: THREE.WebGLRenderer, signal: AbortSignal, share: number): Promise<GroundTextures | null> {
  if (!supportsLocalTextures(renderer)) return null;
  const files = await Promise.all([
    groundFile('layers', LAYER_LIMIT * share, signal), groundFile('road-color', ROAD_LIMIT * share, signal),
    groundFile('road-normal', ROAD_LIMIT * share, signal), groundFile('road-smoothness', ROAD_LIMIT * share, signal),
  ]);
  const [layers, roadColor, roadNormal, roadSmoothness] = files;
  if (!layers || !roadColor || !roadNormal || !roadSmoothness) return null;

  const ground = layeredTexture(layers);
  const [color, normal, smoothness] = [roadColor, roadNormal, roadSmoothness].map(file => localTexture(file));
  const { width, height } = roadColor.mips[0];
  const surface = new THREE.WebGLRenderTarget(width, height, BAKED);
  const baker = new TextureBaker(renderer);
  const material = bakeMaterial(ROAD_SURFACE, { normalMap: { value: normal }, smoothnessMap: { value: smoothness } });
  // The renderer listens first, so it can draw again by then.
  const bakeSurface = (): void => { baker.draw(material, surface); };
  const canvas = renderer.domElement;
  const dispose = (): void => {
    canvas.removeEventListener('webglcontextrestored', bakeSurface);
    for (const item of [ground, color, normal, smoothness, surface, material, baker]) item.dispose();
  };
  try {
    // One layer at a time, because the whole array would hold up a frame.
    for (let layer = 0; layer < LAYERS; layer++) {
      ground.addLayerUpdate(layer);
      ground.needsUpdate = true;
      renderer.initTexture(ground);
      await frame(signal);
    }
    for (const texture of [color, normal, smoothness]) {
      renderer.initTexture(texture);
      await frame(signal);
    }
    await baker.compile([material]);
    signal.throwIfAborted();
    bakeSurface();
    canvas.addEventListener('webglcontextrestored', bakeSurface);
  } catch (error) {
    dispose();
    throw error;
  }
  return { source: 'game', albedo: ground, normal: ground, roadAlbedo: color, roadNormal: surface.texture, glsl: GROUND_GLSL, ready: Promise.resolve(), dispose };
}
