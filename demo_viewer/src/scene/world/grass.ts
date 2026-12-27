import * as THREE from 'three';
import { CLOUD_GLSL } from './airTextures.ts';
import { ATMOSPHERE_GLSL } from './atmosphere.ts';
import { GrassMask, type Footprints } from './grassMask.ts';
import { ZONES_GLSL } from './groundMaterial.ts';
import { GROUND_LAYERS } from './groundTextures.ts';
import { ROAD_NODES_WIDTH } from './roadMap.ts';

/** Metres from the camera to the last blade, and the largest factor for them. */
export const GRASS_RADIUS = 72;
export const MAX_GRASS_FACTOR = 2;
/** Side of a patch in metres. Every patch shows the same blades, turned and mirrored. */
const PATCH = 8;
/** Blades of a patch, and how many stand together. */
const BLADES = 9100;
const TUFT = 7;
/** Up to this distance all blades stand. Farther away fewer and wider ones do. */
const DENSE = 10;
const THINNING = 1.8;
/** Share of its distance at which a blade starts to shrink, and the same for the edge of
 * all grass. Late starts look like blades that jump out of the ground in a flight. */
const SHRINKING = 0.5;
const RIM = 0.45;
/** From here on a blade is a straight triangle. */
const STRAIGHT = 10;
/** Drawn before everything else, near patches first. */
const GRASS_ORDER = -100;
/** Height above the ground that no blade reaches, in metres. */
const TALLEST = 1;
/** Shares of the blades that a patch can draw, each with one draw call. */
const SHARES = [1, 0.66, 0.42, 0.25, 0.14, 0.07, 0.04, 0.02] as const;
/** Longest step of the wind, so that the grass does not jump after a pause. */
const MAX_WIND_STEP = 0.05;
/** Most places that stay clear at once, and how fast the last ones give way to nearer ones. */
export const MAX_CLEARINGS = 16;
const CLEARING_SWAP = 4;
/** Height of the clouds in the ground's shader, for the same shadows. */
const CLOUD_HEIGHT = 1100;
const ROWS = 4;
const VERTICES = ROWS * 2 - 1;

/** Reads the maps of the ground in the same way as the ground itself. `at` is a place
 * in renderer space, x and z. */
const MAPS = /* glsl */`
uniform sampler2D groundHeights;
uniform sampler2D groundSlopes;
uniform sampler2D groundWater;
uniform sampler2D groundSplat1;
uniform sampler2D groundBiome;
uniform highp sampler2DArray groundLayers;
uniform float groundSize;
vec2 grassMap( vec2 at ) { return vec2( -at.x, at.y ) / groundSize + 0.5; }
vec4 grassGrid( vec2 at, sampler2D grid ) {
  vec2 side = vec2( textureSize( grid, 0 ) );
  return textureLod( grid, ( grassMap( at ) * ( side - 1.0 ) + 0.5 ) / side, 0.0 );
}
/** Mean colour of the ground around a place, for a layer and its metres per repeat. */
vec3 grassPicture( vec2 at, float layer, float tiling ) {
  // 32 texels for the whole picture, whatever its size.
  float level = log2( float( textureSize( groundLayers, 0 ).x ) ) - 5.0;
  return textureLod( groundLayers, vec3( vec2( -at.x, at.y ) / tiling, layer ), level ).rgb;
}
`;

/** Roads and rails keep the grass away. Their numbers and nodes are those of the
 * ground's shader. */
const ROADS = /* glsl */`
uniform highp usampler2D roadPieces;
uniform highp sampler2D roadNodes;
vec4 grassNode( int number ) { return texelFetch( roadNodes, ivec2( number % ${ROAD_NODES_WIDTH}, number / ${ROAD_NODES_WIDTH} ), 0 ); }
float grassBeside( vec4 a, vec4 b, vec2 at ) {
  if ( a.w == 0.0 ) return 100.0;
  vec2 way = b.xy - a.xy, to = at - a.xy;
  return length( to - way * clamp( dot( to, way ) / max( dot( way, way ), 0.0001 ), 0.0, 1.0 ) ) - abs( a.w );
}
float grassRoad( vec2 at ) {
  ivec2 side = textureSize( roadPieces, 0 );
  uvec2 pieces = texelFetch( roadPieces, clamp( ivec2( grassMap( at ) * vec2( side ) ), ivec2( 0 ), side - 1 ), 0 ).rg;
  vec2 place = vec2( -at.x, at.y );
  float beside = 100.0;
  for ( int k = 0; k < 2; k ++ ) {
    int number = int( pieces[ k ] );
    if ( number == 0 ) continue;
    vec4 before = grassNode( number - 1 ), a = grassNode( number ), b = grassNode( number + 1 ), after = grassNode( number + 2 );
    beside = min( beside, min( grassBeside( before, a, place ), min( grassBeside( a, b, place ), grassBeside( b, after, place ) ) ) );
  }
  return smoothstep( 0.05, 0.6, beside );
}
`;

const GRASS = 4;
const FOREST = 5;
/** Mean of the height in the pictures of both layers. */
const MEAN_HEIGHT: Readonly<Record<number, number>> = { [GRASS]: 0.52, [FOREST]: 0.41 };
const glslVec = (values: readonly number[]): string => `vec${values.length}( ${values.map(value => value.toFixed(4)).join(', ')} )`;

/** Colour times share, and the share. */
const coverVec = (color: readonly number[], share: number): string => glslVec([...color.map(value => value * share), share]);

/** A colour with a brightness of one. */
function hueVec([r, g, b]: readonly number[]): string {
  const brightness = 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  return glslVec([r! / brightness, g! / brightness, b! / brightness]);
}

/** What a layer looks like from afar in every biome: the tint, and the overlay with its mean share. */
function lookGlsl(name: string, layer: number): string {
  const { tint, overlay } = GROUND_LAYERS[layer];
  const covers = overlay.map(item => item
    ? coverVec(item.color, Math.min(1, (MEAN_HEIGHT[layer] + item.factor) ** item.falloff) * item.opacity)
    : 'vec4( 0.0 )');
  const matrix = (type: string, columns: readonly string[]): string => `const ${type} ${name}_${type === 'mat4x3' ? 'TINT' : 'COVER'} = ${type}( ${columns.slice(0, 4).join(', ')} );`;
  return `${matrix('mat4x3', tint.map(glslVec))}
const vec3 ${name}_TINT_JUNGLE = ${glslVec(tint[4])};
${matrix('mat4', covers)}
const vec4 ${name}_COVER_JUNGLE = ${covers[4]!};\n`;
}

const VERTEX_PARS = /* glsl */`
/** x and z in the patch, rank, and a random number of the tuft. */
attribute vec4 root;
/** Direction, height, side from -1 to 1, and way from the root to the tip. */
attribute vec4 blade;
/** Corner of the patch, mirroring of both axes. */
attribute vec4 patchPlace;
uniform float windTime;
uniform float grassRadius;
/** Share of the blades that grow. */
uniform float grassDensity;
varying vec3 vGrassColor;
varying float vGrassSun;
/** Corner and size of the mask of the footprints. */
uniform sampler2D grassMask;
uniform vec3 grassMaskPlace;
/** x, z, and strength. */
uniform vec3 grassClearings[ ${MAX_CLEARINGS} ];
uniform int grassClearingCount;
${lookGlsl('GRASS', GRASS)}${lookGlsl('FOREST', FOREST)}
// How much grass grows in arid, temperate, tundra, arctic, and jungle, and how high.
const vec4 GRASS_AMOUNT = vec4( 0.4, 1.0, 1.0, 0.25 );
const vec4 GRASS_TALL = vec4( 0.8, 1.0, 0.95, 0.6 );
const float JUNGLE_TALL = 1.15;
// The same for the patches of grass on a forest floor.
const vec4 FOREST_AMOUNT = vec4( 0.2, 0.85, 0.7, 0.15 );
// Colours of the blades with a brightness of one: straw to olive, and dark green in the forest.
const mat4x3 GRASS_HUE = mat4x3( ${[[1.2, 1, 0.5], [0.92, 1, 0.37], [1.0, 1, 0.4], [1.1, 1, 0.75]].map(hueVec).join(', ')} );
const vec3 GRASS_HUE_JUNGLE = ${hueVec([0.7, 1, 0.34])};
const mat4x3 FOREST_HUE = mat4x3( ${[[1.1, 1, 0.45], [0.76, 1, 0.32], [0.88, 1, 0.36], [1, 1, 0.6]].map(hueVec).join(', ')} );
const vec3 FOREST_HUE_JUNGLE = ${hueVec([0.68, 1, 0.28])};
const vec3 BRIGHTNESS = vec3( 0.2126, 0.7152, 0.0722 );
${ZONES_GLSL}float grassRandom( vec2 p ) {
  vec3 q = fract( p.xyx * 0.1031 );
  q += dot( q, q.yzx + 33.33 );
  return fract( ( q.x + q.y ) * q.z );
}
`;

const VERTEX_PLACE = /* glsl */`
vec2 cell = root.xy - ${(PATCH / 2).toFixed(1)};
if ( abs( patchPlace.z ) > 1.5 ) cell = cell.yx;
cell = cell * sign( patchPlace.zw ) + ${(PATCH / 2).toFixed(1)};
vec2 at = patchPlace.xy + cell;
// Another random number for the same tuft in every patch.
float chance = fract( root.w + grassRandom( patchPlace.xy * 0.125 ) );
float tone = fract( chance * 7.31 + blade.x );

float floorHeight = grassGrid( at, groundHeights ).r;
vec3 toCamera = cameraPosition - vec3( at.x, floorHeight, at.y );
float away = length( toCamera );
// Every blade has its own distance up to which it stands, so none comes suddenly.
float rank = root.z / grassDensity;
float reach = rank > 1.0 ? 0.001 : ${DENSE.toFixed(1)} * pow( max( rank, 0.0001 ), -1.0 / ${THINNING.toFixed(1)} );
float grow = 1.0 - smoothstep( ${SHRINKING.toFixed(2)}, 1.0, away / reach );
float rim = smoothstep( ${RIM.toFixed(2)}, 1.0, away / grassRadius );
grow *= 1.0 - rim;
// Right before the eyes and around players fewer tufts stand, for a free view.
float open = smoothstep( 0.6, 3.0, away );
for ( int k = 0; k < grassClearingCount; k ++ ) {
  vec3 clearing = grassClearings[ k ];
  open = min( open, 1.0 - clearing.z * ( 1.0 - smoothstep( 0.35, 1.3, distance( at, clearing.xy ) ) ) );
}
grow *= smoothstep( 0.0, 0.3, open * 1.3 - fract( chance * 3.7 ) );
grow *= 1.0 - textureLod( grassMask, ( at - grassMaskPlace.xy ) / grassMaskPlace.z, 0.0 ).r;

vGrassColor = vec3( 0.0 );
vGrassSun = 1.0;
float high = 0.0;
vec2 aside = vec2( 0.0 );
float up = blade.w;
float bend = 0.0;
vec3 groundUp = vec3( 0.0, 1.0, 0.0 );
vec2 lean = vec2( cos( blade.x ), sin( blade.x ) );
float straight = smoothstep( ${(STRAIGHT / 2).toFixed(1)}, ${(STRAIGHT - 0.5).toFixed(1)}, away );
// Many blades of a patch are too far away, and need no maps.
if ( grow > 0.0 ) {
vec2 map = grassMap( at );
float level = grassGrid( at, groundWater ).r;
float above = floorHeight - level;
vec4 zones = textureLod( groundBiome, map, 0.0 );
// The ground bends and tears the borders of its layers, and so does the grass.
#ifdef GRASS_AIR
vec2 native = vec2( -at.x, at.y );
vec4 patches = textureLod( airNoise, native / 610.0, 0.0 ), spots = textureLod( airNoise, spotPlace( native ), 0.0 );
float grain = clamp( 0.5 + 0.55 * patches.g + 0.45 * spots.b, 0.0, 1.0 );
float tear = groundTear( patches, spots );
map += vec2( spots.g, spots.a ) * 5.0 / groundSize;
float tufts = smoothstep( -0.16, 0.02, spots.g + 0.6 * spots.b );
vec3 light = ( 0.8 + 0.4 * grain ) * mix( vec3( 1.06, 1.0, 0.9 ), vec3( 0.95, 1.01, 1.05 ), clamp( 0.5 + patches.a, 0.0, 1.0 ) );
vGrassSun = 1.0 - 0.5 * cloudCover( at + SUN_DIRECTION.xz / SUN_DIRECTION.y * ( ${CLOUD_HEIGHT.toFixed(1)} - floorHeight ), 1.5 );
#else
float grain = 0.5, tear = 0.0;
float tufts = smoothstep( 0.0, 0.5, sin( at.x * 0.43 + 1.9 * sin( at.y * 0.29 ) ) * sin( at.y * 0.37 + 2.3 * sin( at.x * 0.23 ) ) + 0.2 );
vec3 light = vec3( 1.0 );
#endif
zones = zoneShares( zones, tear );
vec2 weights = textureLod( groundSplat1, map, 0.0 ).rg, wide = textureLod( groundSplat1, map, 3.0 ).rg + 0.0001;
// How much of the green ground is forest.
float share = wide.y / ( wide.x + wide.y );
share = smoothstep( 0.2, 0.8, share + tear * 2.4 * share * ( 1.0 - share ) );
float jungle = max( 0.0, 1.0 - dot( zones, vec4( 1.0 ) ) );
float tall = dot( zones, GRASS_TALL ) + jungle * JUNGLE_TALL;
// The weights fall to a half at the edge of a road, so half of them is not enough.
float cover = smoothstep( 0.4, 0.8, weights.x + weights.y );
cover *= mix( dot( zones, GRASS_AMOUNT ) + jungle, ( dot( zones, FOREST_AMOUNT ) + jungle * 0.95 ) * mix( 0.06, 1.0, tufts ), share );
#ifdef GRASS_ROADS
cover *= grassRoad( at );
#endif
// None on the beach of the ground's shader, whose sand wins over the green soon.
cover *= max( smoothstep( 1.7, 2.6, above + 1.6 * tear + 0.8 * ( grain - 0.5 ) ), smoothstep( 0.03, 0.5, level ) );
grow *= smoothstep( 0.0, 0.12, cover - chance * 0.88 );
grow *= smoothstep( 0.1, 0.5, above );
vec2 slope = grassGrid( at, groundSlopes ).rg;
groundUp = normalize( vec3( slope.x, 1.0, -slope.y ) );
grow *= smoothstep( 0.72, 0.82, groundUp.y );

// Higher and lower places, some metres wide.
float swell = 0.5 + 0.5 * sin( at.x * 0.37 + 2.1 * sin( at.y * 0.23 ) ) * sin( at.y * 0.41 + 1.7 * sin( at.x * 0.19 ) );
high = blade.y * tall * mix( 0.7, 1.15, swell ) * mix( 1.0, 0.95, share ) * grow;
if ( high > 0.015 ) {

// Fewer blades, of which some are low, have to be wider for the same picture.
float width = 0.0095 * inversesqrt( grassDensity ) * sqrt( max( 1.0, pow( away / ${(DENSE * 0.85).toFixed(1)}, ${THINNING.toFixed(1)} ) ) ) * min( 1.0, grow * 3.0 );
float taper = mix( 1.0 - up * up * up, 1.0 - up, straight );
vec2 across = vec2( -lean.y, lean.x );
// Turned to the camera, so that no blade is thinner than a pixel. Written so that
// it never flips.
vec2 facing = normalize( vec2( toCamera.z, -toCamera.x ) + vec2( 0.0001, 0.0 ) );
across = normalize( across * dot( across, facing ) * ( 1.0 - straight ) + facing * mix( 0.25, 1.0, straight ) );

bend = 0.3 + 0.7 * tone;
float gust = 0.5 + 0.5 * sin( windTime * 0.7 + dot( at, vec2( 0.11, 0.07 ) ) );
float sway = ( 0.05 + 0.13 * gust ) * sin( windTime * 2.3 + dot( at, vec2( 0.9, 0.6 ) ) + chance * 4.0 );
float curve = mix( up * up, up, straight );
aside = ( lean * bend + vec2( 0.8, 0.6 ) * sway ) * high * curve + across * blade.z * width * taper;

vec3 grassTint = GRASS_TINT * zones + GRASS_TINT_JUNGLE * jungle;
vec3 forestTint = FOREST_TINT * zones + FOREST_TINT_JUNGLE * jungle;
vec4 grassCover = GRASS_COVER * zones + GRASS_COVER_JUNGLE * jungle;
vec4 forestCover = FOREST_COVER * zones + FOREST_COVER_JUNGLE * jungle;
vec3 grassColor = grassPicture( at, ${GRASS}.0, ${GROUND_LAYERS[GRASS].tiling.toFixed(1)} ) * grassTint;
grassColor = grassColor * ( 1.0 - grassCover.a ) + grassCover.rgb;
vec3 forestColor = grassPicture( at, ${FOREST}.0, ${GROUND_LAYERS[FOREST].tiling.toFixed(1)} ) * forestTint;
forestColor = forestColor * ( 1.0 - forestCover.a ) + forestCover.rgb;
vec3 floorColor = mix( grassColor, forestColor, share ) * light;
// As bright as the ground of the grass, but more olive than it.
vec3 grassHue = GRASS_HUE * zones + GRASS_HUE_JUNGLE * jungle, forestHue = FOREST_HUE * zones + FOREST_HUE_JUNGLE * jungle;
float brightness = dot( grassColor, BRIGHTNESS ) * mix( 1.04, 0.8, share );
vec3 bladeColor = mix( grassHue, forestHue, share ) * brightness * light;
bladeColor = mix( bladeColor, floorColor, 0.3 * ( 1.0 - share ) );
// Some blades are dry, and every tuft is a bit lighter or darker.
bladeColor = mix( bladeColor, vec3( 1.25, 0.97, 0.52 ) * brightness * light, 0.6 * smoothstep( 0.8, 0.95, tone ) * ( 1.0 - 0.7 * share ) );
bladeColor *= mix( 0.72, 1.18, fract( chance * 5.3 ) );
bladeColor *= mix( 0.32, 1.3, up );
// Far away it melts into the ground.
vGrassColor = mix( bladeColor, mix( floorColor, bladeColor, 0.75 * share ), max( rim, 0.5 * smoothstep( 12.0, 44.0, away ) ) );
}
}
vec3 objectNormal = normalize( groundUp + vec3( lean.x, 0.0, lean.y ) * 0.35 * ( 1.0 - straight ) );
`;

const VERTEX_POSITION = /* glsl */`
// The root is a bit below the ground, whose triangles are not exactly the map.
vec3 transformed = vec3( at.x + aside.x, floorHeight + ( high + 0.05 ) * up * mix( 1.0, 0.8, bend * up ) - 0.05, at.y + aside.y );
// Nothing grows here: one point has no pixels.
if ( high < 0.015 ) transformed = vec3( at.x, floorHeight - 1.0, at.y );
`;

/** Share of the blades that stand at a distance. */
export const grassShare = (away: number): number => Math.min(1, (DENSE / Math.max(away, 0.001)) ** THINNING);

/** Number of the draw call for a patch whose nearest point is this far away, when only a
 * share of all blades grows. */
export function shareIndex(away: number, density = 1): number {
  const needed = grassShare(away) * density;
  let index = 0;
  while (index + 1 < SHARES.length && SHARES[index + 1]! >= needed) index++;
  return index;
}

/** Repeatable random numbers from 0 to 1. */
function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = state + 0x6d2b79f5 | 0;
    let value = Math.imul(state ^ state >>> 15, 1 | state);
    value = value + Math.imul(value ^ value >>> 7, 61 | value) ^ value;
    return ((value ^ value >>> 14) >>> 0) / 2 ** 32;
  };
}

/** The blades of a patch in the order of their rank. Every part from the start is
 * spread evenly over the patch. */
export function patchBlades(): { root: Float32Array; blade: Float32Array; curved: Uint16Array; straight: Uint16Array } {
  const root = new Float32Array(BLADES * VERTICES * 4);
  const blade = new Float32Array(BLADES * VERTICES * 4);
  const curved = new Uint16Array(BLADES * (VERTICES - 2) * 3);
  const straight = new Uint16Array(BLADES * 3);
  const next = random(7);
  const tufts = BLADES / TUFT;
  for (let index = 0; index < BLADES; index++) {
    // The first blade of every tuft comes first, then the second one of each.
    const tuft = index % tufts;
    // Two steps that fill the square evenly at every length.
    const x = (0.5 + tuft * 0.7548776662466927) % 1, z = (0.5 + tuft * 0.5698402909980532) % 1;
    const spread = 0.11 * Math.sqrt(next()), turn = next() * Math.PI * 2;
    const place = [x * PATCH + Math.cos(turn) * spread, z * PATCH + Math.sin(turn) * spread, (index + 1) / BLADES, (tuft * 0.6180339887498949) % 1];
    const angle = turn + (next() - 0.5) * 1.6, height = 0.15 + 0.2 * next();
    const first = index * VERTICES;
    for (let corner = 0; corner < VERTICES; corner++) {
      const tip = corner === VERTICES - 1;
      root.set(place, (first + corner) * 4);
      blade.set([angle, height, tip ? 0 : corner % 2 * 2 - 1, Math.floor(corner / 2) / (ROWS - 1)], (first + corner) * 4);
    }
    for (let triangle = 0; triangle < VERTICES - 2; triangle++) {
      curved.set([first + triangle, first + triangle + 1, first + triangle + 2], (index * (VERTICES - 2) + triangle) * 3);
    }
    straight.set([first, first + 1, first + VERTICES - 1], index * 3);
  }
  return { root, blade, curved, straight };
}

/** A place in renderer space. */
export interface Clearing { readonly x: number; readonly z: number }

/** Lowest and highest ground of a patch. */
type Heights = readonly [low: number, high: number];

/** Grass around the camera. The blades stand on fixed places of the world and only
 * the patches in view are drawn, with one draw call for each density. */
export class GrassLayer {
  /** Lit like any other surface. The light and fog of the world can be put into it
   * before the first frame. */
  readonly material: THREE.MeshLambertMaterial;
  private readonly group = new THREE.Group();
  private readonly draws: { geometry: THREE.InstancedBufferGeometry; mesh: THREE.Mesh; places: THREE.InstancedBufferAttribute }[];
  private readonly mask = new GrassMask(GRASS_RADIUS);
  private readonly own = {
    windTime: { value: 0 },
    grassRadius: { value: GRASS_RADIUS },
    grassDensity: { value: 1 },
    grassMask: { value: this.mask.texture },
    grassMaskPlace: { value: this.mask.place },
    grassClearings: { value: Array.from({ length: MAX_CLEARINGS }, () => new THREE.Vector3()) },
    grassClearingCount: { value: 0 },
  } satisfies Record<string, THREE.IUniform>;
  private ground: Readonly<Record<string, THREE.IUniform>> = {};
  private clearings: readonly Clearing[] = [];
  /** Patches in view: their distances and places, and their order from near to far. */
  private readonly away: number[] = [];
  private readonly place: number[] = [];
  private order: number[] = [];
  private readonly counts = SHARES.map(() => 0);
  private readonly changed = SHARES.map(() => false);
  private readonly heights = new Map<number, Heights>();
  private readonly planes = Array.from({ length: 4 }, () => new THREE.Plane());
  private readonly view = new THREE.Matrix4();
  private readonly box = new THREE.Box3();
  private readonly eye = new THREE.Vector3();
  private heightAt?: (x: number, z: number) => number | null;
  private ready = false;
  private wanted = true;
  private lastDraw = 0;

  constructor(parent: THREE.Object3D) {
    this.material = new THREE.MeshLambertMaterial({ side: THREE.DoubleSide });
    this.material.name = 'grass';
    this.material.onBeforeCompile = shader => { this.dress(shader); };
    this.material.customProgramCacheKey = () => `grass ${this.flags()}`;
    const { root, blade, curved, straight } = patchBlades();
    const rootAttribute = new THREE.BufferAttribute(root, 4), bladeAttribute = new THREE.BufferAttribute(blade, 4);
    const curvedIndex = new THREE.BufferAttribute(curved, 1), straightIndex = new THREE.BufferAttribute(straight, 1);
    const most = (2 * Math.ceil(GRASS_RADIUS * MAX_GRASS_FACTOR / PATCH) + 1) ** 2;
    this.draws = SHARES.map((share, index) => {
      const geometry = new THREE.InstancedBufferGeometry();
      // A patch has only blades beyond this distance, if it is not one with more blades.
      const bent = index === 0 || DENSE * share ** (-1 / THINNING) < STRAIGHT;
      const places = new THREE.InstancedBufferAttribute(new Float32Array(most * 4), 4);
      places.setUsage(THREE.DynamicDrawUsage);
      // The renderer asks for these two, but no shader reads them. Without a normal
      // it would shade every triangle flat.
      geometry.setAttribute('position', rootAttribute);
      geometry.setAttribute('normal', rootAttribute);
      geometry.setAttribute('root', rootAttribute);
      geometry.setAttribute('blade', bladeAttribute);
      geometry.setAttribute('patchPlace', places);
      geometry.setIndex(bent ? curvedIndex : straightIndex);
      geometry.setDrawRange(0, Math.ceil(BLADES * share) * (bent ? (VERTICES - 2) * 3 : 3));
      geometry.instanceCount = 0;
      const mesh = new THREE.Mesh(geometry, this.material);
      mesh.name = 'grass';
      // Before the ground, whose pixels cost more and are hidden by the blades.
      mesh.renderOrder = GRASS_ORDER + index;
      mesh.frustumCulled = false;
      mesh.matrixAutoUpdate = mesh.matrixWorldAutoUpdate = false;
      mesh.receiveShadow = true;
      mesh.raycast = () => {};
      this.group.add(mesh);
      return { geometry, mesh, places };
    });
    this.group.name = 'grass';
    this.group.visible = false;
    parent.add(this.group);
  }

  get visible(): boolean { return this.wanted; }
  set visible(value: boolean) {
    this.wanted = value;
    this.group.visible = value && this.ready;
  }

  /** Change how far the grass reaches: a factor of `GRASS_RADIUS`. */
  setDistance(factor: number): void {
    const radius = GRASS_RADIUS * Math.min(MAX_GRASS_FACTOR, Math.max(0, factor));
    this.own.grassRadius.value = radius;
    this.mask.setRadius(radius);
  }

  /** Let only a share of the blades grow. They are wider, so the ground stays covered. */
  setDensity(share: number): void { this.own.grassDensity.value = Math.min(1, Math.max(SHARES.at(-1)!, share)); }

  /** Take over the maps of the ground by their names in its shaders. The uniforms stay
   * shared, so new values need no new call. With `airNoise` the borders, the colours,
   * and the shadows of the clouds are those of the ground; with `roadPieces` and
   * `roadNodes` the roads stay free. Without `heightAt` only the sides of the view
   * decide which patches are drawn. */
  setGround(uniforms: Readonly<Record<string, THREE.IUniform>>, heightAt?: (x: number, z: number) => number | null): void {
    this.ground = { ...uniforms };
    this.heightAt = heightAt;
    this.heights.clear();
    // The shader has to take the new uniforms.
    this.material.dispose();
    this.material.needsUpdate = true;
    this.ready = true;
    this.visible = this.wanted;
  }

  /** Thin out the grass around these places in renderer space, such as the feet of
   * the players. The nearest ones to the camera count. */
  setClearings(places: readonly Clearing[]): void { this.clearings = places; }

  /** Keep the grass out of these foundations. It costs nothing while they stay the same,
   * so it can be called before each picture. */
  setFootprints(...footprints: readonly Footprints[]): void { this.mask.set(footprints); }

  /** Choose the patches for a frame that is about to be drawn. */
  update(camera: THREE.Camera): void {
    if (!this.ready || !this.wanted) return;
    const now = performance.now() / 1000;
    this.own.windTime.value += Math.min(MAX_WIND_STEP, Math.max(0, now - this.lastDraw));
    this.lastDraw = now;

    this.eye.setFromMatrixPosition(camera.matrixWorld);
    this.mask.update(this.eye.x, this.eye.z);
    this.chooseClearings();
    this.view.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    const m = this.view.elements;
    // Only the four sides, because near and far depend on the kind of depth buffer.
    for (let side = 0; side < 4; side++) {
      const row = side >> 1, sign = side % 2 ? -1 : 1;
      this.planes[side]!.setComponents(m[3]! + sign * m[row]!, m[7]! + sign * m[4 + row]!, m[11]! + sign * m[8 + row]!, m[15]! + sign * m[12 + row]!);
    }
    const { away: distances, place: places } = this;
    const radius = this.own.grassRadius.value;
    let seen = 0;
    const { x: eyeX, y: eyeY, z: eyeZ } = this.eye;
    const reach = Math.ceil(radius / PATCH);
    const column = Math.floor(eyeX / PATCH), row = Math.floor(eyeZ / PATCH);
    if (this.heights.size > 4096) this.heights.clear();
    for (let j = row - reach; j <= row + reach; j++) {
      for (let i = column - reach; i <= column + reach; i++) {
        const x = i * PATCH, z = j * PATCH;
        const dx = Math.max(x - eyeX, 0, eyeX - x - PATCH), dz = Math.max(z - eyeZ, 0, eyeZ - z - PATCH);
        if (dx * dx + dz * dz >= radius * radius) continue;
        const heights = this.patchHeights(i, j);
        if (!heights) continue;
        const [low, high] = heights;
        const dy = Math.max(low - eyeY, 0, eyeY - high);
        const away = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (away >= radius) continue;
        this.box.min.set(x - 1, low - TALLEST, z - 1);
        this.box.max.set(x + PATCH + 1, high + TALLEST, z + PATCH + 1);
        const { planes } = this;
        if (!this.inFront(planes[0]!) || !this.inFront(planes[1]!) || !this.inFront(planes[2]!) || !this.inFront(planes[3]!)) continue;
        // One of the eight ways to lay a square.
        const way = Math.imul(i, 0x9e3779b1) ^ Math.imul(j, 0x85ebca6b);
        const mirrorX = (way >>> 13 & 1 ? 1 : -1) * (way >>> 17 & 1 ? 1 : 2), mirrorZ = way >>> 21 & 1 ? 1 : -1;
        distances[seen] = away;
        places[seen * 4] = x;
        places[seen * 4 + 1] = z;
        places[seen * 4 + 2] = mirrorX;
        places[seen++ * 4 + 3] = mirrorZ;
      }
    }
    // Near blades hide the ones behind them.
    const { order, counts, changed } = this;
    // The order of the last picture is almost the right one, and sorts fast.
    if (order.length !== seen) this.order = Array.from({ length: seen }, (_, at) => at);
    this.order.sort((a, b) => distances[a]! - distances[b]!);
    counts.fill(0);
    changed.fill(false);
    for (const from of this.order) {
      const draw = shareIndex(distances[from]!, this.own.grassDensity.value);
      const { array } = this.draws[draw]!.places;
      const at = counts[draw]!++ * 4;
      if (array[at] !== places[from * 4] || array[at + 1] !== places[from * 4 + 1]) changed[draw] = true;
      for (let k = 0; k < 4; k++) array[at + k] = places[from * 4 + k]!;
    }
    this.draws.forEach(({ geometry, mesh, places: own }, draw) => {
      const count = counts[draw]!;
      geometry.instanceCount = count;
      mesh.visible = count > 0;
      if (!changed[draw] || count === 0) return;
      own.clearUpdateRanges();
      own.addUpdateRange(0, count * 4);
      own.needsUpdate = true;
    });
  }

  dispose(): void {
    this.group.removeFromParent();
    for (const { geometry } of this.draws) geometry.dispose();
    this.material.dispose();
    this.mask.dispose();
  }

  /** Whether some part of the box is on the inner side. */
  private inFront({ normal, constant }: THREE.Plane): boolean {
    const { min, max } = this.box;
    // A flat side with an open height range.
    const y = normal.y === 0 ? 0 : normal.y * (normal.y > 0 ? max.y : min.y);
    return normal.x * (normal.x > 0 ? max.x : min.x) + y + normal.z * (normal.z > 0 ? max.z : min.z) + constant >= 0;
  }

  /** Null for a patch outside the terrain. */
  private patchHeights(i: number, j: number): Heights | null {
    const { heightAt } = this;
    if (!heightAt) return [-Infinity, Infinity];
    const key = i * 0x10000 + j;
    const known = this.heights.get(key);
    if (known) return known;
    let low = Infinity, high = -Infinity;
    for (let step = 0; step < 25; step++) {
      const height = heightAt((i + step % 5 / 4) * PATCH, (j + Math.floor(step / 5) / 4) * PATCH);
      if (height === null) continue;
      low = Math.min(low, height);
      high = Math.max(high, height);
    }
    if (low > high) return null;
    this.heights.set(key, [low, high]);
    return [low, high];
  }

  /** What the shader can use beside the maps that it always needs. */
  private flags(): string {
    const { airNoise, roadPieces, roadNodes } = this.ground;
    return `${airNoise ? '#define GRASS_AIR\n' : ''}${roadPieces && roadNodes ? '#define GRASS_ROADS\n' : ''}`;
  }

  /** The places nearest to the camera. The strength of each one depends on its distance
   * to the first one without a slot, so none starts or ends suddenly. */
  private chooseClearings(): void {
    const { grassClearings, grassClearingCount } = this.own;
    const { x: eyeX, z: eyeZ } = this.eye;
    const near = this.clearings
      .map(({ x, z }) => ({ x, z, away: Math.hypot(x - eyeX, z - eyeZ) }))
      .filter(({ away }) => away < this.own.grassRadius.value)
      .sort((a, b) => a.away - b.away);
    const limit = near[MAX_CLEARINGS]?.away ?? Infinity;
    grassClearingCount.value = Math.min(near.length, MAX_CLEARINGS);
    for (let index = 0; index < grassClearingCount.value; index++) {
      const { x, z, away } = near[index]!;
      grassClearings.value[index]!.set(x, z, Math.min(1, (limit - away) / CLEARING_SWAP));
    }
  }

  private dress(shader: THREE.WebGLProgramParametersWithUniforms): void {
    Object.assign(shader.uniforms, this.ground, this.own);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', () => `${this.flags()}#include <common>\n${VERTEX_PARS}${MAPS}
#ifdef GRASS_AIR
${ATMOSPHERE_GLSL}${CLOUD_GLSL}
#endif
#ifdef GRASS_ROADS
${ROADS}
#endif
`)
      .replace('#include <beginnormal_vertex>', () => VERTEX_PLACE)
      .replace('#include <begin_vertex>', () => VERTEX_POSITION);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vGrassColor;\nvarying float vGrassSun;')
      .replace('#include <color_fragment>', 'diffuseColor.rgb = vGrassColor;')
      .replace('#include <aomap_fragment>', 'reflectedLight.directDiffuse *= vGrassSun;')
      // Both sides of a blade are lit like the ground below it.
      .replace('#include <normal_fragment_begin>', 'vec3 normal = normalize( vNormal );\nvec3 nonPerturbedNormal = normal;');
  }
}
