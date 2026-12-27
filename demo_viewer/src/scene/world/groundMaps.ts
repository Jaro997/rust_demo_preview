import * as THREE from 'three';
import { NO_WATER, type GroundData } from '../../replay/groundTypes.ts';
import { roadTextures } from './roadMap.ts';
import { TextureBaker, bakeMaterial } from './textureBaker.ts';

/** Metres below the ground at which places without water have their water. */
const DRY = 5;

/** Slopes of the ground along native x and z. A wide filter hides the steps of the
 * stored heights. */
const SLOPES = /* glsl */`
uniform sampler2D heights;
uniform float cell;
out vec4 outColor;
void main() {
  ivec2 p = ivec2( gl_FragCoord.xy ), last = textureSize( heights, 0 ) - 1;
  float h[ 9 ];
  for ( int i = 0; i < 9; i ++ ) h[ i ] = texelFetch( heights, clamp( p + ivec2( i % 3 - 1, i / 3 - 1 ), ivec2( 0 ), last ), 0 ).r;
  outColor = vec4(
    ( h[ 2 ] + 2.0 * h[ 5 ] + h[ 8 ] - h[ 0 ] - 2.0 * h[ 3 ] - h[ 6 ] ) / ( 8.0 * cell ),
    ( h[ 6 ] + 2.0 * h[ 7 ] + h[ 8 ] - h[ 0 ] - 2.0 * h[ 1 ] - h[ 2 ] ) / ( 8.0 * cell ), 0.0, 1.0 );
}
`;

/** The maps of the ground as textures, by their names in the shaders. */
export interface GroundMaps {
  readonly values: Readonly<Record<MapName, unknown>>;
  dispose(): void;
}
const MAP_NAMES = ['groundHeights', 'groundSlopes', 'groundWater', 'groundBiome', 'groundSplat0', 'groundSplat1', 'groundSize', 'roadPieces', 'roadNodes'] as const;
type MapName = typeof MAP_NAMES[number];
export type MapUniforms = Readonly<Record<MapName, THREE.IUniform>>;

/** Uniforms without a map yet. Materials keep them, so the shaders can be built before
 * there is a map, and serve the next one as well. */
export function mapUniforms(): MapUniforms {
  return Object.fromEntries(MAP_NAMES.map(name => [name, { value: null }])) as Record<MapName, THREE.IUniform>;
}

/** Metres of the ground below a renderer-space point, or null outside the map. */
export function groundHeightAt({ worldSize, heightSide, heights, heightScale, heightOffset }: GroundData, x: number, z: number): number | null {
  const scale = (heightSide - 1) / worldSize;
  const column = (worldSize / 2 - x) * scale, row = (worldSize / 2 + z) * scale;
  const left = Math.floor(column), top = Math.floor(row);
  if (!(left >= 0 && top >= 0 && left < heightSide - 1 && top < heightSide - 1)) return null;
  const at = top * heightSide + left, fx = column - left, fz = row - top;
  const near = heights[at]! * (1 - fx) + heights[at + 1]! * fx;
  const far = heights[at + heightSide]! * (1 - fx) + heights[at + heightSide + 1]! * fx;
  return (near * (1 - fz) + far * fz) * heightScale + heightOffset;
}

function gridTexture(values: Float32Array<ArrayBuffer>, side: number): THREE.DataTexture {
  const texture = new THREE.DataTexture(values, side, side, THREE.RedFormat, THREE.FloatType);
  texture.magFilter = texture.minFilter = THREE.LinearFilter;
  return texture;
}

function weightTexture(values: Uint8Array, side: number, anisotropy: number): THREE.DataTexture {
  const texture = new THREE.DataTexture(values as Uint8Array<ArrayBuffer>, side, side);
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = anisotropy;
  return texture;
}

/** The water level in metres. Places without water get one below their ground. */
export function waterLevels(ground: GroundData): Float32Array<ArrayBuffer> {
  const { waterSide, water, heightSide, heights, heightScale, heightOffset } = ground;
  const levels = new Float32Array(waterSide * waterSide);
  const scale = (heightSide - 1) / (waterSide - 1);
  for (let row = 0; row < waterSide; row++) {
    const from = Math.round(row * scale) * heightSide;
    for (let column = 0; column < waterSide; column++) {
      const at = row * waterSide + column, level = water[at]!;
      levels[at] = level === NO_WATER
        ? heights[from + Math.round(column * scale)]! * heightScale + heightOffset - DRY
        : level * heightScale + heightOffset;
    }
  }
  return levels;
}

/** Hand the maps to the graphics card, one per frame, because all at once would hold
 * up the picture. `pause` waits for the next frame and throws when nobody wants the
 * maps any more. */
export async function groundMaps(renderer: THREE.WebGLRenderer, ground: GroundData, pause: () => Promise<void>): Promise<GroundMaps> {
  const { heightSide, heights, heightScale, heightOffset, worldSize } = ground;
  const garbage: { dispose(): void }[] = [];
  const own = <T extends THREE.Texture>(texture: T): T => {
    garbage.push(texture);
    texture.needsUpdate = true;
    return texture;
  };
  const dispose = (): void => { for (const item of garbage) item.dispose(); };
  try {
    const metres = new Float32Array(heightSide * heightSide);
    for (let index = 0; index < metres.length; index++) metres[index] = heights[index]! * heightScale + heightOffset;
    const height = own(gridTexture(metres, heightSide));
    renderer.initTexture(height);
    await pause();
    const slopes = new THREE.WebGLRenderTarget(heightSide, heightSide, {
      depthBuffer: false, type: THREE.HalfFloatType, format: THREE.RGFormat, generateMipmaps: true,
      magFilter: THREE.LinearFilter, minFilter: THREE.LinearMipmapLinearFilter, anisotropy: 4,
    });
    const baker = new TextureBaker(renderer);
    const material = bakeMaterial(SLOPES, { heights: { value: height }, cell: { value: worldSize / (heightSide - 1) } });
    const bake = (): void => { baker.draw(material, slopes); };
    const canvas = renderer.domElement;
    garbage.push(slopes, baker, material, { dispose: () => { canvas.removeEventListener('webglcontextrestored', bake); } });
    await baker.compile([material]);
    bake();
    canvas.addEventListener('webglcontextrestored', bake);
    await pause();
    const water = own(gridTexture(waterLevels(ground), ground.waterSide));
    const biome = own(weightTexture(ground.biome, ground.biomeSide, 1));
    for (const texture of [water, biome]) renderer.initTexture(texture);
    await pause();
    const splats = [];
    for (const weights of [ground.splat0, ground.splat1]) {
      const splat = own(weightTexture(weights, ground.splatSide, 4));
      renderer.initTexture(splat);
      splats.push(splat);
      await pause();
    }
    const roads = roadTextures(ground);
    for (const texture of [roads.pieces, roads.nodes]) renderer.initTexture(own(texture));
    await pause();
    return {
      values: {
        groundHeights: height, groundSlopes: slopes.texture, groundWater: water, groundBiome: biome,
        groundSplat0: splats[0], groundSplat1: splats[1], groundSize: worldSize, roadPieces: roads.pieces, roadNodes: roads.nodes,
      },
      dispose,
    };
  } catch (error) {
    dispose();
    throw error;
  }
}
