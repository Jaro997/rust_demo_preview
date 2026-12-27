import * as THREE from 'three';
import { applyAlphaRule } from './materialAlpha.ts';
import { filtered } from './textureFilter.ts';
import { groundCover } from './world/groundCover.ts';
import { BLOCKS, type LocalTexture, type Look, type TextureUse, type UvTransform } from './localFiles.ts';

// The game's Standard shaders in terms of the viewer's material. One program draws
// nearly all of them: channel swizzles are uniforms, and an absent map is a small
// constant texture. The game lights metal with reflections of its sky. The viewer
// has no reflection map, so the hemisphere light stands in for one.

/** Extensions that the block formats need. */
const EXTENSIONS = ['WEBGL_compressed_texture_s3tc', 'WEBGL_compressed_texture_s3tc_srgb', 'EXT_texture_compression_rgtc', 'EXT_texture_compression_bptc'] as const;

/** True when this graphics card draws the game's textures as they are. */
export function supportsLocalTextures(renderer: THREE.WebGLRenderer): boolean {
  return EXTENSIONS.every(name => renderer.extensions.has(name));
}

const FORMATS: Readonly<Record<LocalTexture['format'], THREE.CompressedPixelFormat>> = {
  [BLOCKS.BC1]: THREE.RGBA_S3TC_DXT1_Format,
  [BLOCKS.BC3]: THREE.RGBA_S3TC_DXT5_Format,
  [BLOCKS.BC4]: THREE.RED_RGTC1_Format,
  [BLOCKS.BC5]: THREE.RED_GREEN_RGTC2_Format,
  [BLOCKS.BC7]: THREE.RGBA_BPTC_Format,
  [BLOCKS.RGBA8]: THREE.RGBAFormat as unknown as THREE.CompressedPixelFormat,
};

/** A texture whose blocks go to the graphics card unchanged. */
export function localTexture({ format, srgb, mips }: LocalTexture): THREE.CompressedTexture {
  const texture = new THREE.CompressedTexture([...mips], mips[0].width, mips[0].height, FORMATS[format]);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = mips.length > 1 ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter;
  texture.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  texture.needsUpdate = true;
  return filtered(texture);
}

/** Another texture with the same image. Both share the memory on the card. */
export function shareTexture<T extends THREE.Texture>(texture: T): T {
  const copy = texture.clone() as T;
  // `needsUpdate` would send the shared image to the card again.
  copy.version = texture.version;
  return copy;
}

/** The same image with its own coordinates. */
export function placed(texture: THREE.Texture, uv: UvTransform): THREE.Texture {
  const copy = shareTexture(texture);
  copy.repeat.set(uv[0], uv[1]);
  copy.offset.set(uv[2], uv[3]);
  return copy;
}

function constantTexture(value: number): THREE.DataTexture {
  const texture = new THREE.DataTexture(new Uint8Array(4).fill(value), 1, 1);
  texture.needsUpdate = true;
  return texture;
}

/** A flat normal in the block format of the game's normal maps, so that the real
 * map can replace it without another program. */
function flatNormal(): THREE.CompressedTexture {
  const texture = localTexture({ format: BLOCKS.BC5, srgb: false, layers: 1, mips: [{ width: 4, height: 4, data: new Uint8Array(16).fill(128, 0, 2).fill(128, 8, 10) }] });
  return texture;
}

export const WHITE = constantTexture(255);
export const BLACK = constantTexture(0);
/** Linear light that a grain turns into one. */
const GREY = constantTexture(Math.round(255 / 4.5948));
export const FLAT = flatNormal();

/** Matrix and constant that turn a sampled value into the wanted channels. */
export function swizzle(channels: string): { matrix: THREE.Matrix4; constant: THREE.Vector4 } {
  const matrix = new Array<number>(16).fill(0);
  const constant = [0, 0, 0, 0];
  for (let to = 0; to < 4; to++) {
    const from = 'rgba'.indexOf(channels[to]);
    if (from >= 0) matrix[from * 4 + to] = 1;
    else constant[to] = Number(channels[to]);
  }
  return { matrix: new THREE.Matrix4().fromArray(matrix), constant: new THREE.Vector4().fromArray(constant) };
}

const VERTEX_PARS = /* glsl */`
uniform vec4 lookUv;
varying vec2 vLookUv;
#if LOOK_LAYERS > 0 || LOOK_COVER == 2
  attribute vec4 paint;
  varying vec4 vPaint;
#endif
#if LOOK_LAYERS > 0 || LOOK_GRAINS > 0
  varying vec2 vPlainUv;
  varying vec2 vSecondUv;
#endif
#if LOOK_COVER > 0
  uniform float groundCoverScale;
  varying vec2 vCoverUv;
#endif
void main() {
  vLookUv = uv * lookUv.xy + lookUv.zw;
  #if LOOK_LAYERS > 0 || LOOK_COVER == 2
    vPaint = paint;
  #endif
  #if LOOK_COVER > 0
    vec4 coverAt = vec4( position, 1.0 );
    #ifdef USE_INSTANCING
      coverAt = instanceMatrix * coverAt;
    #endif
    #ifdef USE_BATCHING
      poolFetch();
      coverAt = poolPlace * coverAt;
    #endif
    vCoverUv = ( modelMatrix * coverAt ).xz * vec2( - groundCoverScale, groundCoverScale ) + 0.5;
  #endif
  #if LOOK_LAYERS > 0 || LOOK_GRAINS > 0
    vPlainUv = uv;
    #ifdef USE_UV1
      vSecondUv = uv1;
    #else
      vSecondUv = uv;
    #endif
  #endif
`;

const FRAGMENT_PARS = /* glsl */`
varying vec2 vLookUv;
uniform sampler2D reliefMap;
uniform mat4 mapMatrix;
uniform vec4 mapConstant;
uniform sampler2D occlusionMap;
uniform vec4 occlusionChannel;
uniform float occlusionStrength;
uniform sampler2D surfaceMap;
uniform mat4 surfaceMatrix;
uniform vec4 surfaceConstant;
uniform float surfaceSmoothness;
uniform float specularWorkflow;
uniform sampler2D emissionMap;
uniform mat4 emissionMatrix;
uniform vec4 emissionConstant;
vec4 lookSwizzle( const in vec4 value, const in mat4 channels, const in vec4 constant ) {
  return channels * value + constant;
}
#if LOOK_LAYERS > 0 || LOOK_COVER == 2
  varying vec4 vPaint;
#endif
#if LOOK_LAYERS > 0 || LOOK_GRAINS > 0
  varying vec2 vPlainUv;
  varying vec2 vSecondUv;
#endif
#if LOOK_COVER > 0
  uniform sampler2D groundCover;
  uniform float groundCoverScale;
  uniform vec3 coverBlend;
  uniform sampler2D coverMask;
  varying vec2 vCoverUv;
#endif
#if LOOK_GRAINS > 0
  /** Twice middle grey is one: the grain leaves the mean colour alone. */
  vec3 grainColor( const in sampler2D map, const in vec2 at, const in float strength ) {
    return mix( vec3( 1.0 ), texture2D( map, at ).rgb * 4.5948, strength );
  }
  vec3 grainNormal( const in vec3 surface, const in sampler2D map, const in vec2 at, const in float strength ) {
    vec2 slope = ( texture2D( map, at ).rg * 2.0 - 1.0 ) * strength;
    mat3 grainFrame = getTangentFrame( - vViewPosition, surface, at );
    return normalize( surface + grainFrame[ 0 ] * slope.x + grainFrame[ 1 ] * slope.y );
  }
#endif
#if LOOK_LAYERS > 0
  void paintLayer( inout vec3 surface, const in float painted, const in sampler2D map, const in vec4 mapUv, const in vec4 color, const in sampler2D mask, const in vec4 maskUv, const in vec4 blend ) {
    vec2 at = mix( vPlainUv, vSecondUv, blend.x ) * maskUv.xy + maskUv.zw;
    float amount = texture2D( mask, at ).r;
    amount = mix( amount, 1.0 - amount, blend.y );
    amount = clamp( pow( max( amount * painted * blend.z, 0.0 ), blend.w ), 0.0, 1.0 );
    surface = mix( surface, texture2D( map, mix( vPlainUv, vSecondUv, color.w ) * mapUv.xy + mapUv.zw ).rgb * color.rgb, amount );
  }
#endif
void main() {
`;

const MAP_FRAGMENT = /* glsl */`
diffuseColor *= lookSwizzle( texture2D( map, vMapUv ), mapMatrix, mapConstant );
LOOK_PAINT
vec4 lookSurface = lookSwizzle( texture2D( surfaceMap, vLookUv ), surfaceMatrix, surfaceConstant );
`;

const COVER = /* glsl */`
#if LOOK_COVER > 0
{
  // The shape decides, not its relief: small bumps would tear the cover to shreds.
  float faces = inverseTransformDirection( nonPerturbedNormal, viewMatrix ).y;
  #if LOOK_COVER == 1
    float covered = faces * coverBlend.x + coverBlend.y;
  #elif LOOK_COVER == 2
    float covered = vPaint.a * coverBlend.y;
  #else
    float covered = texture2D( coverMask, vLookUv ).r * coverBlend.y;
  #endif
  covered = groundCoverScale > 0.0 ? clamp( pow( max( covered, 0.0 ), coverBlend.z ), 0.0, 1.0 ) : 0.0;
  #if LOOK_COVER != 1
    covered *= smoothstep( 0.55, 0.85, faces );
  #endif
  diffuseColor.rgb = mix( diffuseColor.rgb, texture2D( groundCover, vCoverUv ).rgb, covered );
  lookSurface.rgb *= 1.0 - covered;
  roughnessFactor = mix( roughnessFactor, 0.95, covered );
}
#endif
`;

const LIGHTS_PHYSICAL = /* glsl */`
#include <lights_physical_fragment>
{
  vec3 reflected = mix( mix( vec3( 0.04 ), diffuseColor.rgb, lookSurface.r ), lookSurface.rgb, specularWorkflow );
  float strongest = max( reflected.r, max( reflected.g, reflected.b ) );
  material.specularColor = material.specularColorBlended = reflected;
  material.diffuseContribution = diffuseColor.rgb * mix( 1.0 - lookSurface.r, 1.0 - strongest, specularWorkflow );
  #ifdef LOOK_LEAF
    // Some leaf is always seen edge on. A full glancing reflection there turns
    // whole crowns white.
    material.specularColor = material.specularColorBlended = vec3( 0.01 );
    material.specularF90 = 0.02;
  #endif
}
`;

/** Leaves are thin and point everywhere. Their own normals would make every second
 * one black, so they take half of their light as the ground below them does. */
const LEAF_NORMAL = /* glsl */`
#ifdef LOOK_LEAF
  vec3 leafLight = texture2D( leafMap, vLookUv ).rgb;
  float leafShare = smoothstep( 0.02, 0.2, max( leafLight.r, max( leafLight.g, leafLight.b ) ) );
  diffuseColor.rgb = min( diffuseColor.rgb, vec3( 0.9 ) );
  normal = normalize( mix( normal, viewMatrix[ 1 ].xyz, 0.5 * leafShare ) );
#endif
`;

/** The sun on the far side of a leaf. The light loop leaves the last directional
 * light with its shadow in `directLight`. */
const LEAF_LIGHT = /* glsl */`
#include <lights_fragment_begin>
#if defined( LOOK_LEAF ) && NUM_DIR_LIGHTS > 0
  reflectedLight.directDiffuse += directLight.color * saturate( dot( - geometryNormal, directLight.direction ) + 0.25 ) * leafShare * min( leafColor * leafLight, vec3( 1.0 ) ) * BRDF_Lambert( diffuseColor.rgb );
#endif
`;

/** Half of the light from the sky stands in for its reflection. */
export const LIGHTS_MAPS = /* glsl */`
#include <lights_fragment_maps>
#if NUM_HEMI_LIGHTS > 0
  radiance += 0.5 * RECIPROCAL_PI * getHemisphereLightIrradiance( hemisphereLights[ 0 ], reflect( - geometryViewDir, geometryNormal ) );
#endif
`;

const OCCLUSION = /* glsl */`
{
  float occlusion = mix( 1.0, dot( texture2D( occlusionMap, vLookUv ), occlusionChannel ), occlusionStrength );
  reflectedLight.indirectDiffuse *= occlusion;
  reflectedLight.indirectSpecular *= occlusion;
}
`;

const EMISSION = /* glsl */`
totalEmissiveRadiance *= lookSwizzle( texture2D( emissionMap, vLookUv ), emissionMatrix, emissionConstant ).rgb;
`;

/** The uniforms of materials that are made here, for whoever paints with their colours. */
const PAINTS = new WeakMap<THREE.Material, Readonly<Record<string, THREE.IUniform>>>();
export const paintOf = (material: THREE.Material): Readonly<Record<string, THREE.IUniform>> | undefined => PAINTS.get(material);
export function setPaint(material: THREE.Material, uniforms: Readonly<Record<string, THREE.IUniform>>): void { PAINTS.set(material, uniforms); }

/** A material and the textures it still waits for. */
export interface LocalMaterial<M extends THREE.Material = THREE.Material> {
  readonly material: M;
  /** Textures that the first picture needs. */
  readonly base: readonly TextureUse[];
  /** Textures that only refine the picture. */
  readonly details: readonly TextureUse[];
  /** Hand over a loaded texture. */
  set(use: TextureUse, texture: THREE.Texture): void;
}

/** Share of the relief in the fine pictures on rocks. At full strength a rock that is
 * close by breaks up into black and white patches. */
const GRAIN_RELIEF = 0.35;

const linearRgb = (color: THREE.Color, rgb: readonly number[]): THREE.Color => color.setRGB(rgb[0], rgb[1], rgb[2], THREE.LinearSRGBColorSpace);

export const NORMAL_MAP = THREE.ShaderChunk.normal_fragment_maps.replaceAll('texture2D( normalMap,', 'texture2D( reliefMap,');

/** Build the viewer's material for a material of the game. Players wear those with
 * `worn`: their cutouts are hair and frayed cloth. */
export function localMaterial(look: Look, worn = false): LocalMaterial<THREE.MeshStandardMaterial> {
  const { grains = [], cover, leaf } = look;
  const material = new THREE.MeshStandardMaterial({ name: look.name, side: look.doubleSided ? THREE.DoubleSide : THREE.FrontSide, vertexColors: look.vertexColors });
  linearRgb(material.color, look.color);
  linearRgb(material.emissive, look.emission);
  material.map = placed(WHITE, look.uv);
  material.normalMap = placed(FLAT, look.uv);
  material.normalScale.setScalar(look.normalScale);
  if (look.mode === 'mask') applyAlphaRule(material, { mode: 'mask', cutoff: look.cutoff, ...(look.solid && { solid: look.solid }), ...(worn && { strands: true }) });
  else if (look.mode === 'blend') applyAlphaRule(material, { mode: 'blend', opacity: look.color[3], decal: look.decal });

  const { map, normalMap, occlusionMap, surfaceMap, emissionMap, layers } = look;
  // The shadow of a cutout reads the same channel.
  if (map) material.userData.alphaChannel = map.channels[3];
  const setters = new Map<TextureUse, (texture: THREE.Texture) => void>();
  const uniforms: Record<string, THREE.IUniform> = {
    lookUv: { value: new THREE.Vector4().fromArray(look.uv) },
    occlusionStrength: { value: occlusionMap ? look.occlusionStrength : 0 },
    surfaceSmoothness: { value: look.smoothness },
    specularWorkflow: { value: look.specularWorkflow ? 1 : 0 },
  };
  const own = (name: string, use: TextureUse | null, placeholder: THREE.Texture): void => {
    const uniform = uniforms[name] = { value: placeholder };
    if (use) setters.set(use, texture => { uniform.value = texture; });
  };
  const channels = (name: string, own: string, constant?: readonly number[]): void => {
    const { matrix, constant: fixed } = swizzle(own);
    uniforms[`${name}Matrix`] = { value: matrix };
    uniforms[`${name}Constant`] = { value: constant ? fixed.fromArray(constant) : fixed };
  };

  setPaint(material, uniforms);
  if (map) setters.set(map, texture => { material.map!.dispose(); material.map = placed(texture, look.uv); });
  channels('map', map?.channels ?? '1111');
  // The renderer has a shader for normal maps of two channels and one for the others.
  // The flat map stays in the material, so that loading never asks for a new shader.
  own('reliefMap', normalMap, FLAT);
  own('occlusionMap', occlusionMap, WHITE);
  // Occlusion is in green. A texture with one channel holds it in red.
  uniforms.occlusionChannel = { value: occlusionMap?.channels[1] === 'r' ? new THREE.Vector4(1, 0, 0, 0) : new THREE.Vector4(0, 1, 0, 0) };
  own('surfaceMap', surfaceMap, BLACK);
  if (surfaceMap) channels('surface', surfaceMap.channels);
  else channels('surface', '0000', look.specularWorkflow ? [...look.specular, 1] : [look.metalness, 0, 0, 1]);
  own('emissionMap', emissionMap, BLACK);
  channels('emission', emissionMap?.channels ?? '1111');
  let samplers = '';
  let paint = '';
  layers.forEach((layer, i) => {
    own(`layerMap${i}`, layer.map, WHITE);
    own(`layerMask${i}`, layer.mask, WHITE);
    uniforms[`layerUv${i}`] = { value: new THREE.Vector4().fromArray(layer.uv) };
    uniforms[`layerColor${i}`] = { value: new THREE.Vector4(layer.color[0], layer.color[1], layer.color[2], layer.mapSecond ? 1 : 0) };
    uniforms[`layerMaskUv${i}`] = { value: new THREE.Vector4().fromArray(layer.maskUv) };
    uniforms[`layerBlend${i}`] = { value: new THREE.Vector4(layer.maskSecond ? 1 : 0, layer.invert ? 1 : 0, layer.factor, layer.falloff) };
    samplers += `uniform sampler2D layerMap${i}, layerMask${i}; uniform vec4 layerUv${i}, layerMaskUv${i}, layerBlend${i}; uniform vec4 layerColor${i};\n`;
    paint += `paintLayer( diffuseColor.rgb, vPaint.${'rgba'[layer.vertex]}, layerMap${i}, layerUv${i}, layerColor${i}, layerMask${i}, layerMaskUv${i}, layerBlend${i} );\n`;
  });

  let relief = '';
  grains.forEach((grain, i) => {
    own(`grainMap${i}`, grain.map, GREY);
    own(`grainNormal${i}`, grain.normalMap, FLAT);
    uniforms[`grainUv${i}`] = { value: new THREE.Vector4().fromArray(grain.uv) };
    // The weight of the layer holds for its relief as well.
    uniforms[`grainBlend${i}`] = { value: new THREE.Vector2(grain.strength, GRAIN_RELIEF * grain.strength * grain.normalScale) };
    samplers += `uniform sampler2D grainMap${i}, grainNormal${i}; uniform vec4 grainUv${i}; uniform vec2 grainBlend${i};\n`;
    const at = `${grain.second ? 'vSecondUv' : 'vPlainUv'} * grainUv${i}.xy + grainUv${i}.zw`;
    paint += `diffuseColor.rgb *= grainColor( grainMap${i}, ${at}, grainBlend${i}.x );\n`;
    relief += `normal = grainNormal( normal, grainNormal${i}, ${at}, grainBlend${i}.y );\n`;
  });
  if (cover) {
    own('coverMask', cover.mask, WHITE);
    uniforms.coverBlend = { value: new THREE.Vector3(cover.up, cover.factor, cover.falloff) };
    Object.assign(uniforms, groundCover);
  }
  if (leaf) {
    own('leafMap', leaf.map, BLACK);
    uniforms.leafColor = { value: new THREE.Vector3().fromArray(leaf.color) };
    samplers += 'uniform sampler2D leafMap; uniform vec3 leafColor;\n';
  }
  const shape = `${leaf ? 'leaf' : ''}/${layers.map(layer => layer.vertex).join('')}/${grains.map(grain => Number(grain.second)).join('')}/${cover?.by ?? ''}`;

  material.defines = {
    ...material.defines,
    LOOK_LAYERS: layers.length,
    LOOK_GRAINS: grains.length,
    ...(leaf && { LOOK_LEAF: '' }),
    LOOK_COVER: cover ? { slope: 1, paint: 2, mask: 3 }[cover.by] : 0,
    ...((layers.some(layer => layer.maskSecond || layer.mapSecond) || grains.some(grain => grain.second)) && { USE_UV1: '' }),
  };
  const cutout = look.mode === 'mask' ? material.onBeforeCompile.bind(material) : undefined;
  material.onBeforeCompile = (shader, renderer) => {
    cutout?.(shader, renderer);
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader.replace('void main() {', VERTEX_PARS);
    shader.fragmentShader = shader.fragmentShader
      .replace('void main() {', samplers + FRAGMENT_PARS)
      .replace('#include <map_fragment>', MAP_FRAGMENT.replace('LOOK_PAINT', paint))
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = 1.0 - lookSurface.a * surfaceSmoothness;')
      .replace('#include <normal_fragment_maps>', `${NORMAL_MAP}\n${relief}${COVER}${LEAF_NORMAL}`)
      .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = 0.0;')
      .replace('#include <emissivemap_fragment>', EMISSION)
      .replace('#include <lights_physical_fragment>', LIGHTS_PHYSICAL)
      .replace('#include <lights_fragment_begin>', LEAF_LIGHT)
      .replace('#include <lights_fragment_maps>', LIGHTS_MAPS)
      .replace('#include <aomap_fragment>', OCCLUSION);
  };
  material.customProgramCacheKey = () => `local-${look.mode}-${shape}`;

  const present = (uses: readonly (TextureUse | null)[]): TextureUse[] => uses.filter(use => use !== null);
  return {
    material,
    base: present([map, cover?.mask ?? null, ...layers.flatMap(layer => [layer.map, layer.mask])]),
    details: present([normalMap, surfaceMap, occlusionMap, emissionMap, leaf?.map ?? null, ...grains.flatMap(grain => [grain.map, grain.normalMap])]),
    set: (use, texture) => { setters.get(use)?.(texture); },
  };
}

/** Free a material and its copies of shared textures. */
export function disposeLocalMaterial({ material }: LocalMaterial): void {
  if (material instanceof THREE.MeshStandardMaterial) {
    material.map?.dispose();
    material.normalMap?.dispose();
  }
  material.dispose();
}
