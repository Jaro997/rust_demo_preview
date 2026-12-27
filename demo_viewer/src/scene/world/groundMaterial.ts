import * as THREE from 'three';
import { CLOUD_GLSL } from './airTextures.ts';
import { PATCH_GLSL } from './groundPatches.ts';
import { GROUND_GLSL, GROUND_LAYERS } from './groundTextures.ts';
import { ROAD_NODES_WIDTH } from './roadMap.ts';

/** Height of the clouds whose shadows lie on the ground, for the way of the light. */
const CLOUD_HEIGHT = 1100;
const LAYERS = GROUND_LAYERS.length;

/** What the ground and its grass share. Snow ends in patches: thinly spread it would
 * lie like a white veil on the land. */
export const ZONES_GLSL = /* glsl */`
/** Where a place lies in the noise with the smaller patches. */
vec2 spotPlace( vec2 at ) { return mat2( 0.7986, 0.6018, -0.6018, 0.7986 ) * at / 173.0 + 0.4; }
/** Bends the borders of layers and biomes. */
float groundTear( vec4 patches, vec4 spots ) { return 1.4 * patches.b + 0.8 * spots.r + 0.9 * spots.b; }
vec4 zoneShares( vec4 zones, float tear ) {
  float cold = smoothstep( 0.35, 0.65, zones.w + tear * 1.6 * zones.w * ( 1.0 - zones.w ) );
  return vec4( zones.xyz * ( 1.0 - cold ) / max( 1.0 - zones.w, 0.001 ), cold );
}
`;

const VERTEX_PARS = /* glsl */`
${PATCH_GLSL}
varying vec3 vGround;
void main() {
`;

const FRAGMENT_PARS = /* glsl */`
uniform sampler2D groundSlopes;
uniform sampler2D groundWater;
uniform sampler2D groundSplat0;
uniform sampler2D groundSplat1;
uniform sampler2D groundBiome;
uniform highp sampler2DArray groundLayers;
uniform sampler2D roadColors;
uniform sampler2D roadShapes;
uniform highp usampler2D roadPieces;
uniform highp sampler2D roadNodes;
uniform float groundSize;
/** 1 where nothing else shows the rail tracks. */
uniform float railPaint;
/** Metres per repeat, and frequency, start, and way of the second picture. */
uniform vec4 layerScale[ ${LAYERS} ];
/** A layer's tint in the four biomes of the map, and in the jungle. */
uniform mat4 layerTint[ ${LAYERS} ];
uniform vec3 layerTintJungle[ ${LAYERS} ];
/** Colour and opacity of the dust that arid land lays over a layer and of the snow in
 * the arctic, and how they cover it. */
uniform vec4 layerDust[ ${LAYERS} ];
uniform vec4 layerDustShape[ ${LAYERS} ];
uniform vec4 layerSnow[ ${LAYERS} ];
uniform vec4 layerSnowShape[ ${LAYERS} ];
varying vec3 vGround;
${GROUND_GLSL}
${CLOUD_GLSL}

${ZONES_GLSL}

/** What the ground is like at one place. */
struct Ground { vec3 color; vec3 normal; float smoothness; float occlusion; };

/** The nearest road or rail: metres to its middle line, metres along it, half of its
 * width, and its direction. The width is zero when there is none. */
void roadPiece( int number, vec2 at, inout vec4 road, inout vec2 way ) {
  if ( number < 1 ) return;
  ivec2 place = ivec2( number % ${ROAD_NODES_WIDTH}, number / ${ROAD_NODES_WIDTH} );
  vec4 a = texelFetch( roadNodes, place, 0 );
  if ( a.w == 0.0 ) return;
  vec2 b = texelFetch( roadNodes, ivec2( ( number + 1 ) % ${ROAD_NODES_WIDTH}, ( number + 1 ) / ${ROAD_NODES_WIDTH} ), 0 ).xy - a.xy;
  float size = max( length( b ), 0.0001 );
  vec2 unit = b / size, to = at - a.xy;
  float along = clamp( dot( to, unit ), 0.0, size );
  float beside = length( to - unit * along );
  if ( road.w != 0.0 && beside >= abs( road.x ) ) return;
  float side = unit.x * to.y - unit.y * to.x;
  road = vec4( side < 0.0 ? - beside : beside, a.z + along, 0.0, a.w );
  way = unit;
}

void paintRoad( int number, vec2 at, vec2 dx, vec2 dy, float grain, inout Ground ground ) {
  vec4 road = vec4( 0.0 );
  vec2 way = vec2( 1.0, 0.0 );
  roadPiece( number, at, road, way );
  roadPiece( number - 1, at, road, way );
  roadPiece( number + 1, at, road, way );
  if ( road.w == 0.0 ) return;
  vec2 across = vec2( - way.y, way.x );
  float pixel = max( length( dx ), length( dy ) );
  if ( road.w < 0.0 ) {
    // The bed of a rail line, with its track where no model shows one.
    float beside = abs( road.x ), ballast = 1.0 - smoothstep( 1.7, 2.3 + pixel, beside + grain * 0.5 );
    vec4 a, s;
    groundSample( groundLayers, 7.0, at / 2.2, dx / 2.2, dy / 2.2, a, s );
    ground.color = mix( ground.color, a.rgb * 0.62, ballast );
    ground.smoothness = mix( ground.smoothness, 0.2, ballast );
    if ( railPaint > 0.0 ) {
      float near = 1.0 - smoothstep( 0.15, 0.6, pixel );
      float sleeper = mix( 0.4, ( 1.0 - smoothstep( 0.12, 0.12 + pixel, abs( fract( road.y / 0.62 ) - 0.5 ) * 0.62 ) ), near );
      sleeper *= 1.0 - smoothstep( 1.25, 1.27 + pixel, beside );
      ground.color = mix( ground.color, vec3( 0.045, 0.032, 0.024 ), sleeper );
      float rail = 1.0 - smoothstep( 0.05, 0.06 + pixel, abs( beside - 0.75 ) );
      ground.color = mix( ground.color, vec3( 0.13, 0.085, 0.06 ), rail * min( 1.0, 0.1 / pixel ) );
    }
    return;
  }
  float width = road.w * 2.0;
  vec2 uv = vec2( road.x / width + 0.5, road.y / ( width * 2.0 ) );
  if ( abs( uv.x - 0.5 ) > 0.5 ) return;
  mat2 turn = mat2( across.x / width, way.x / ( width * 2.0 ), across.y / width, way.y / ( width * 2.0 ) );
  vec2 dux = turn * dx, duy = turn * dy;
  vec4 color = textureGrad( roadColors, uv, dux, duy );
  vec4 shape = textureGrad( roadShapes, uv, dux, duy );
  // The edge is ragged near by and soft from afar.
  float cover = smoothstep( 0.35, 0.65, color.a ) * smoothstep( 0.5, 0.5 - 0.03 - pixel / width, abs( uv.x - 0.5 ) );
  ground.color = mix( ground.color, color.rgb * vec3( 1.07, 1.0, 0.93 ) * ( 0.88 + grain * 0.35 ), cover );
  ground.smoothness = mix( ground.smoothness, shape.z * 0.7, cover );
  ground.occlusion = mix( ground.occlusion, shape.w, cover );
  vec2 tilt = shape.xy * 2.0 - ${(254 / 255).toFixed(5)};
  vec2 bump = across * tilt.x + way * tilt.y;
  ground.normal = normalize( mix( ground.normal, vec3( - bump.x, 1.0, bump.y ), cover * 0.8 ) );
}

Ground readGround() {
  Ground ground;
  // Native x runs against the renderer's.
  vec2 at = vec2( - vGround.x, vGround.z );
  vec2 dx = dFdx( at ), dy = dFdy( at );
  vec2 map = at / groundSize + 0.5;
  float away = distance( cameraPosition, vGround );
  vec4 zones = texture2D( groundBiome, map );
  vec4 patches = texture2D( airNoise, at / 610.0 ), spots = texture2D( airNoise, spotPlace( at ) );
  float grain = clamp( 0.5 + 0.55 * patches.g + 0.45 * spots.b, 0.0, 1.0 );
  // The map has straight borders between some layers. Bent a little and torn into
  // patches they look grown.
  vec2 bent = map + vec2( spots.g, spots.a ) * 5.0 / groundSize;
  vec4 splat0 = texture2D( groundSplat0, bent, 0.8 ), splat1 = texture2D( groundSplat1, bent, 0.8 );
  float tear = groundTear( patches, spots );
  zones = zoneShares( zones, tear );
  float jungle = max( 0.0, 1.0 - dot( zones, vec4( 1.0 ) ) );
  splat0.y = smoothstep( 0.3, 0.7, splat0.y + tear * 2.2 * splat0.y * ( 1.0 - splat0.y ) );
  vec2 wide = textureLod( groundSplat1, bent, 3.0 ).xy + 0.0001;
  float woods = wide.y / ( wide.x + wide.y );
  woods = smoothstep( 0.2, 0.8, woods + tear * 2.4 * woods * ( 1.0 - woods ) );
  splat1.xy = ( splat1.x + splat1.y ) * vec2( 1.0 - woods, woods );

  // Files without a map guess it from colours, and take bright sand for snow.
  splat0.z += splat0.y * zones.x;
  splat0.y *= 1.0 - zones.x;

  // No snow and no sand lie where water licks the stones.
  float level = texture2D( groundWater, map ).r;
  float above = vGround.y - level;
  // A beach where green ground would run into the sea.
  float beach = ( 1.0 - smoothstep( 0.7, 2.3, above + 1.6 * tear + 0.8 * ( grain - 0.5 ) ) ) * ( 1.0 - smoothstep( 0.03, 0.5, level ) ) * ( 1.0 - zones.w );
  splat0.z += beach * ( splat0.x + splat1.x + splat1.y );
  splat0.x *= 1.0 - beach;
  splat1.xy *= 1.0 - beach;
  float covered = smoothstep( 0.9, 2.4, above + grain );

  vec4 sumColor = vec4( 0.0 );
  vec4 sumShape = vec4( 0.0 );
  // The higher stones of one layer stand out of the next one. From afar they mix.
  float sharp = mix( 14.0, 5.0, smoothstep( 20.0, 220.0, away ) );
  for ( int layer = 0; layer < ${LAYERS}; layer ++ ) {
    float weight = layer < 4 ? splat0[ layer ] : splat1[ layer - 4 ];
    if ( weight < 0.025 ) continue;
    vec4 scale = layerScale[ layer ];
    vec4 color, shape;
    vec2 uv = at / scale.x, ux = dx / scale.x, uy = dy / scale.x;
    groundSample( groundLayers, float( layer ), uv, ux, uy, color, shape );
    float second = 0.55 * clamp( ( away - scale.z ) / scale.w, 0.0, 1.0 );
    if ( second > 0.0 ) {
      const mat2 TURN = mat2( 0.7986, 0.6018, -0.6018, 0.7986 );
      vec4 otherColor, otherShape;
      groundSample( groundLayers, float( layer ), TURN * uv * scale.y, TURN * ux * scale.y, TURN * uy * scale.y, otherColor, otherShape );
      otherShape.xy = otherShape.xy * TURN;
      color = mix( color, otherColor, second );
      shape = mix( shape, otherShape, second );
    }
    vec3 tint = ( layerTint[ layer ] * zones ).rgb + layerTintJungle[ layer ] * jungle;
    vec4 dust = layerDust[ layer ], snow = layerSnow[ layer ];
    vec4 dustShape = layerDustShape[ layer ], snowShape = layerSnowShape[ layer ];
    vec2 share = clamp( pow( color.a + vec2( dustShape.x, snowShape.x ), vec2( dustShape.y, snowShape.y ) ), 0.0, 1.0 );
    share *= vec2( dust.a, snow.a ) * zones.xw * covered;
    vec4 cover = vec4( dust.rgb * share.x + snow.rgb * share.y, share.x + share.y );
    vec2 coverShape = dustShape.zw * share.x + snowShape.zw * share.y;
    color.rgb = color.rgb * tint * ( 1.0 - cover.a ) + cover.rgb;
    shape.z = shape.z * ( 1.0 - cover.a ) + coverShape.x;
    shape.xy *= 1.0 - cover.a + coverShape.y;
    float stand = weight * exp2( sharp * ( weight + color.a * 0.45 - 1.0 ) );
    sumColor += vec4( color.rgb, 1.0 ) * stand;
    sumShape += shape * stand;
  }
  sumShape /= max( sumColor.a, 1e-6 );
  ground.color = sumColor.rgb / max( sumColor.a, 1e-6 );
  ground.color *= 0.8 + 0.4 * grain;
  ground.color *= mix( vec3( 1.06, 1.0, 0.9 ), vec3( 0.95, 1.01, 1.05 ), clamp( 0.5 + patches.a, 0.0, 1.0 ) );
  ground.smoothness = sumShape.z * 0.75;
  ground.occlusion = mix( 1.0, sumShape.w, 0.75 );
  vec2 bump = sumShape.xy * mix( 1.0, 0.7, smoothstep( 30.0, 400.0, away ) );
  ground.normal = vec3( - bump.x, 1.0, bump.y );

  // Each texel names up to two roads. The second one lies below the first one.
  ivec2 side = textureSize( roadPieces, 0 );
  uvec2 pieces = texelFetch( roadPieces, clamp( ivec2( map * vec2( side ) ), ivec2( 0 ), side - 1 ), 0 ).rg;
  if ( pieces.g > 0u ) paintRoad( int( pieces.g ), at, dx, dy, grain, ground );
  if ( pieces.r > 0u ) paintRoad( int( pieces.r ), at, dx, dy, grain, ground );

  // Wet up to some hand widths above the water.
  float wet = 1.0 - smoothstep( 0.05, 0.75 + 0.5 * grain, above );
  ground.color *= mix( 1.0, 0.5, wet );
  ground.smoothness = mix( ground.smoothness, 0.45, wet );

  vec2 slope = texture2D( groundSlopes, ( map * float( textureSize( groundSlopes, 0 ).x - 1 ) + 0.5 ) / float( textureSize( groundSlopes, 0 ).x ) ).rg;
  // Slopes along native x, so the sign turns once more.
  ground.normal = normalize( vec3( ground.normal.x / ground.normal.y + slope.x, 1.0, ground.normal.z / ground.normal.y - slope.y ) );
  return ground;
}

float cloudShade() {
  vec2 place = vGround.xz + SUN_DIRECTION.xz / SUN_DIRECTION.y * ( ${CLOUD_HEIGHT.toFixed(1)} - vGround.y );
  return 1.0 - 0.5 * cloudCover( place, 1.5 );
}
void main() {
`;

/** Values of every layer. Only arid and arctic land lay something over the layers. */
function layerUniforms(): Record<string, THREE.IUniform> {
  const tints = GROUND_LAYERS.map(({ tint: [arid, temperate, tundra, arctic] }) =>
    new THREE.Matrix4().makeBasis(...[arid, temperate, tundra].map(color => new THREE.Vector3(...color)) as [THREE.Vector3, THREE.Vector3, THREE.Vector3]).setPosition(...arctic));
  const color = (biome: 0 | 3): THREE.Vector4[] => GROUND_LAYERS.map(({ overlay: { [biome]: over } }) => over ? new THREE.Vector4(...over.color, over.opacity) : new THREE.Vector4(0, 0, 0, 0));
  const shape = (biome: 0 | 3): THREE.Vector4[] => GROUND_LAYERS.map(({ overlay: { [biome]: over } }) => over ? new THREE.Vector4(over.factor, over.falloff, over.smoothness, over.normal) : new THREE.Vector4(0, 1, 0, 0));
  return {
    layerScale: { value: GROUND_LAYERS.map(look => new THREE.Vector4(look.tiling, look.uvMix, look.uvMixStart, look.uvMixDistance)) },
    layerTint: { value: tints },
    layerTintJungle: { value: GROUND_LAYERS.map(({ tint }) => new THREE.Vector3(...tint[4])) },
    layerDust: { value: color(0) }, layerDustShape: { value: shape(0) },
    layerSnow: { value: color(3) }, layerSnowShape: { value: shape(3) },
  };
}

/** Uniforms of the ground that do not depend on the map. */
export type GroundLook = Record<'groundLayers' | 'roadColors' | 'roadShapes' | 'railPaint' | 'airNoise', THREE.IUniform>;

/** Let a material draw patches of the ground instead of a mesh. */
function patched(material: THREE.Material, uniforms: Record<string, THREE.IUniform>, key: string, change?: (shader: { vertexShader: string; fragmentShader: string }) => void): void {
  material.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('void main() {', change ? VERTEX_PARS : `${PATCH_GLSL}void main() {`)
      .replace('#include <beginnormal_vertex>', 'vec3 objectNormal = vec3( 0.0, 1.0, 0.0 );')
      .replace('#include <begin_vertex>', `vec3 transformed = patchPosition();${change ? '\nvGround = transformed;' : ''}`);
    change?.(shader);
  };
  material.customProgramCacheKey = () => key;
}

/** The ground with all its pictures. */
export function groundMaterial(maps: Readonly<Record<string, THREE.IUniform>>, look: GroundLook, patches: Record<string, THREE.IUniform>): THREE.MeshStandardMaterial {
  const material = new THREE.MeshStandardMaterial({ name: 'ground', polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
  patched(material, { ...maps, ...look, ...patches, ...layerUniforms() }, 'ground', shader => {
    shader.fragmentShader = shader.fragmentShader
      .replace('void main() {', FRAGMENT_PARS)
      .replace('#include <map_fragment>', 'Ground ground = readGround();\ndiffuseColor.rgb = ground.color;')
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = clamp( 1.0 - ground.smoothness, 0.3, 1.0 );')
      .replace('#include <normal_fragment_maps>', 'normal = normalize( ( viewMatrix * vec4( ground.normal, 0.0 ) ).xyz );')
      .replace('#include <aomap_fragment>', `float shade = cloudShade();
reflectedLight.directDiffuse *= shade * mix( 1.0, ground.occlusion, 0.5 );
reflectedLight.directSpecular *= shade * ground.occlusion;
reflectedLight.indirectDiffuse *= ground.occlusion;`);
  });
  return material;
}

/** The same shape in one plain colour. */
export function plainGround(maps: Readonly<Record<string, THREE.IUniform>>, patches: Record<string, THREE.IUniform>, material: THREE.MeshStandardMaterial | THREE.MeshBasicMaterial): void {
  const { groundHeights, groundSize, groundSlopes } = maps;
  patched(material, { groundHeights: groundHeights!, groundSize: groundSize!, groundSlopes: groundSlopes!, ...patches }, `plain ground ${material.type}`);
}
