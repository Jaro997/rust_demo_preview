import * as THREE from 'three';
import { WATER_LEVELS, type GraphicsSettings } from '../../graphics.ts';
import { NO_WATER, type GroundData } from '../../replay/groundTypes.ts';
import type { Vec3 } from '../../replay/types.ts';
import { SKY_GLSL } from './sky.ts';
import type { WaterTextures } from './groundTextures.ts';

/** Cells along one side of a tile, each culled on its own. */
const TILE = 128;
/** Metres from the map to the end of the sea. */
const HORIZON = 26_000;

export type WaterQuality = GraphicsSettings['water'];

/** What the game's water materials say. Colours are linear, `extinction` and `scatter`
 * per metre: the light of the ground fades with the first, and the colour of the water
 * itself takes over with the second. */
interface Kind {
  readonly color: Vec3;
  readonly extinction: Vec3;
  readonly scatter: number;
}

const linear = (rgb: Vec3): Vec3 => rgb.map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4) as unknown as Vec3;
/** `beaufort_5.asset`, the usual sea around the mainland. */
const SEA: Kind = { color: linear([0.0819, 0.1327, 0.199]), extinction: [0.144, 0.0828, 0.014], scatter: 0.6 };
/** `river.mat`, which also has a look of its own for the jungle. */
const RIVER: Kind = { color: linear([0.2035, 0.2294, 0.2448]), extinction: [0.15, 0.1, 0.25], scatter: 1.7143 };
const JUNGLE: Kind = { color: linear([0.4943, 0.548, 0.4236]), extinction: [0.8, 0.32, 0.9], scatter: 2 }
/** Share of the light that comes back straight from above, by the refraction of 1.333 in
 * `ocean.mat`. */
const MIRROR = ((1.333 - 1) / (1.333 + 1)) ** 2;
/** Light that shines through the waves of the sea, and how much of it at least. */
const THROUGH = linear([0.1372, 0.2842, 0.454]), THROUGH_BASE = 0.15, THROUGH_SUN = 0.05;
/** Foam at the shore up to this depth, in metres, its colour, and its opacity. */
const FOAM_DEPTH = 0.95, FOAM_COLOR = linear([0.66, 0.66, 0.66]), FOAM_OPACITY = 0.56;
/** Waves that roll onto a beach: metres from one to the next, and metres per second.
 * The game's 5.41 for the speed has no unit; half of it looks like the game [I]. */
const ROLL_LENGTH = 12, ROLL_SPEED = 2.7;
/** Colour of a sandy or stony ground in the light, for the share of its light that a
 * single blend cannot take away colour by colour [I]. */
const GROUND: Vec3 = [0.16, 0.14, 0.11];

const vec3 = (values: readonly number[]): string => `vec3( ${values.map(value => value.toFixed(5)).join(', ')} )`;
const kindGlsl = (name: string, { color, extinction, scatter }: Kind): string =>
  `const vec3 ${name}_COLOR = ${vec3(color)}, ${name}_EXTINCTION = ${vec3(extinction)};\nconst float ${name}_SCATTER = ${scatter.toFixed(4)};`;

const VERTEX = /* glsl */`
#include <fog_pars_vertex>
/** Metres that the water falls per metre, towards x and z. */
attribute vec2 fall;
varying vec3 vPlace;
varying vec2 vFall;
void main() {
  vPlace = position;
  vFall = fall;
  vec4 mvPosition = viewMatrix * vec4( position, 1.0 );
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}
`;

const FRAGMENT = /* glsl */`
// The sea stays darker than the sky, so the horizon is a clear line.
#define HAZE_LIMIT 0.62
#include <common>
#include <fog_pars_fragment>
uniform sampler2D groundHeights;
uniform sampler2D groundBiome;
uniform sampler2D waves;
uniform sampler2D swell;
uniform sampler2D foamMap;
/** Turns the texels of both wave pictures into slopes. */
uniform vec2 waveScale;
/** 1 with the foam of the game. */
uniform float foamGame;
uniform float groundSize;
uniform float waterTime;
/** 0 low, 1 medium, 2 high. */
uniform int waterQuality;
varying vec3 vPlace;
varying vec2 vFall;
${SKY_GLSL}
${kindGlsl('SEA', SEA)}
${kindGlsl('RIVER', RIVER)}
${kindGlsl('JUNGLE', JUNGLE)}

float floorAt( vec2 at ) {
  vec2 map = vec2( - at.x, at.y ) / groundSize + 0.5;
  float side = float( textureSize( groundHeights, 0 ).x );
  return texture2D( groundHeights, ( clamp( map, 0.0, 1.0 ) * ( side - 1.0 ) + 0.5 ) / side ).r;
}
vec2 waveSlope( sampler2D picture, vec2 uv ) { return texture2D( picture, uv ).rg * waveScale.x + waveScale.y; }
/** The same waves, carried along by a current. Two copies take turns, so that neither
 * is ever torn far apart. */
vec2 carried( sampler2D picture, vec2 at, vec2 flow, float metres ) {
  float turn = waterTime * 0.35;
  vec2 phase = fract( vec2( turn, turn + 0.5 ) );
  vec2 first = waveSlope( picture, ( at - flow * ( phase.x - 0.5 ) / 0.35 ) / metres );
  vec2 second = waveSlope( picture, ( at - flow * ( phase.y - 0.5 ) / 0.35 ) / metres + 0.37 );
  return mix( first, second, abs( phase.x * 2.0 - 1.0 ) );
}

void main() {
  vec3 toCamera = cameraPosition - vPlace;
  float away = length( toCamera );
  vec3 view = toCamera / away;
  vec2 at = vPlace.xz;

  float outside = length( max( abs( at ) - groundSize * 0.5, 0.0 ) );
  float depth = max( vPlace.y - floorAt( at ), 0.0 ) + outside * 0.2;
  // The sea has the height zero, and all other water lies higher.
  float inland = smoothstep( 0.02, 0.3, vPlace.y );
  float jungle = 0.0;
  if ( inland > 0.0 ) jungle = inland * clamp( 1.0 - dot( texture2D( groundBiome, vec2( - at.x, at.y ) / groundSize + 0.5 ), vec4( 1.0 ) ), 0.0, 1.0 );
  vec3 ownColor = mix( mix( SEA_COLOR, RIVER_COLOR, inland ), JUNGLE_COLOR, jungle );
  vec3 extinction = mix( mix( SEA_EXTINCTION, RIVER_EXTINCTION, inland ), JUNGLE_EXTINCTION, jungle );
  float scatter = mix( mix( SEA_SCATTER, RIVER_SCATTER, inland ), JUNGLE_SCATTER, jungle );

  // Swell, wind waves, and ripples in tiles like those of the game: 73 and 8 metres on
  // the sea and 10 metres on rivers. The picture with 780 metres breaks the repeats.
  vec2 slope;
  float shoreFoam = 0.0;
  float calm = smoothstep( 0.0, 2.5, depth );
  if ( waterQuality == 0 ) {
    slope = waveSlope( swell, at / 47.0 + waterTime * vec2( 0.012, 0.007 ) ) * 0.16;
  } else {
    vec2 sea = vec2( 0.0 ), river = vec2( 0.0 );
    if ( inland < 1.0 ) {
      float uneven = 0.75 + 0.6 * texture2D( airNoise, at / 780.0 ).b;
      sea = waveSlope( swell, at / 73.0 + waterTime * vec2( 0.018, 0.012 ) ) * 0.3 * uneven;
      sea += waveSlope( waves, at.yx / 31.0 + waterTime * vec2( - 0.021, 0.026 ) ).yx * 0.28 * uneven;
      sea += waveSlope( waves, at / 8.0 + waterTime * vec2( 0.055, 0.055 ) ) * 0.25;
      sea *= 0.3 + 0.7 * calm;
    }
    if ( inland > 0.0 ) {
      float steep = length( vFall );
      if ( waterQuality == 2 && steep > 0.0005 ) {
        vec2 flow = vFall / steep * min( 0.6 + steep * 25.0, 3.0 );
        river = carried( waves, at, flow, 10.0 ) * 0.4 + carried( swell, at, flow * 0.7, 4.3 ) * 0.3;
        river *= 0.7 + min( steep * 12.0, 1.2 );
      } else {
        river = waveSlope( waves, at / 10.0 + waterTime * vec2( 0.044, 0.044 ) ) * 0.35;
        river += waveSlope( swell, at / 6.1 + waterTime * vec2( 0.05, - 0.05 ) ) * 0.25;
      }
      river *= 0.4 + 0.6 * smoothstep( 0.0, 0.8, depth );
    }
    slope = mix( sea, river, inland );

    // Lines of waves that come in where the ground rises to the beach.
    if ( waterQuality == 2 && inland < 1.0 && depth < 3.0 && away < 500.0 ) {
      vec2 rise = vec2( floorAt( at + vec2( 6.0, 0.0 ) ) - floorAt( at - vec2( 6.0, 0.0 ) ), floorAt( at + vec2( 0.0, 6.0 ) ) - floorAt( at - vec2( 0.0, 6.0 ) ) ) / 12.0;
      float grade = max( length( rise ), 0.03 );
      float patches = texture2D( airNoise, at / 90.0 ).b;
      // Metres to the shore, bent so that no line is straight.
      float shore = depth / grade + patches * 9.0;
      float turn = shore / ${ROLL_LENGTH.toFixed(1)} + waterTime * ${(ROLL_SPEED / ROLL_LENGTH).toFixed(4)};
      float crest = 0.5 + 0.5 * cos( turn * PI2 );
      float strength = smoothstep( 0.05, 0.35, depth ) * ( 1.0 - smoothstep( 0.6, 2.4, depth ) ) * smoothstep( - 0.35, 0.25, texture2D( airNoise, at / 210.0 + waterTime * 0.004 ).a ) * ( 1.0 - inland ) * ( 1.0 - smoothstep( 250.0, 500.0, away ) );
      crest *= crest;
      slope += rise / grade * sin( turn * PI2 ) * crest * 0.35 * strength;
      // The front breaks, and foam stays behind it.
      float behind = fract( turn );
      shoreFoam = strength * ( 0.8 * smoothstep( 0.8, 0.98, crest ) + 0.35 * smoothstep( 0.45, 1.0, behind ) );
    }
  }
  // Seen flat from afar only the fronts of waves show, which is a rougher mirror.
  slope /= 1.0 + away * 0.0028;
  vec3 normal = normalize( vec3( - slope.x, 1.0, - slope.y ) );

  float facing = clamp( dot( normal, view ), 0.0, 1.0 );
  float mirror = ${MIRROR.toFixed(4)} + ${(1 - MIRROR).toFixed(4)} * pow( 1.0 - facing, 5.0 ) * ( 1.0 - 0.35 * smoothstep( 50.0, 900.0, away ) );
  vec3 bounce = reflect( - view, normal );
  bounce.y = abs( bounce.y ) + 0.02;
  bounce = normalize( bounce );
  float glint = max( dot( bounce, SUN_DIRECTION ), 0.0 );
  float shade = 1.0;
  vec3 sky;
  if ( waterQuality == 0 ) sky = skyHaze( bounce );
  else {
    sky = skyColor( bounce, 4.0 );
    shade = 1.0 - 0.5 * cloudCover( at + SUN_DIRECTION.xz * 1640.0, 1.5 );
  }
  sky += SUN_LIGHT * shade * ( 0.1 * pow( glint, 130.0 ) + 0.05 * pow( glint, 24.0 ) );

  // The way through the water, whose surface bends the view downwards.
  float way = depth / sqrt( 1.0 - ( 1.0 - view.y * view.y ) * 0.5625 );
  vec3 light = ( SUN_LIGHT * SUN_DIRECTION.y * shade + SKY_LIGHT ) * RECIPROCAL_PI;
  float body = 1.0 - exp( - way * scatter );
  vec3 clear = exp( - way * extinction ) * ( 1.0 - body );
  float against = max( dot( view, - SUN_DIRECTION ), 0.0 );
  vec3 through = ${vec3(THROUGH)} * ( ${THROUGH_BASE.toFixed(2)} + ${THROUGH_SUN.toFixed(2)} * against * against ) * ( 1.0 - inland );
  vec3 color = ( ownColor + through ) * light * body;
  // One blend can only darken all colours alike. It takes the most, and what is too
  // much for the others comes back in the colour of a usual ground.
  float seen = min( clear.r, min( clear.g, clear.b ) );
  color += ${vec3(GROUND)} * light * ( clear - seen );
  float cover = 1.0 - seen;

  // Foam where the water ends.
  float edge = 1.0 - smoothstep( 0.0, ${FOAM_DEPTH.toFixed(2)}, depth );
  float foam = 0.0;
  if ( waterQuality == 0 ) foam = 0.5 * edge * edge * edge * ( 1.0 - inland );
  else if ( edge > 0.0 || shoreFoam > 0.0 ) {
    float broad = texture2D( airNoise, at / 53.0 + waterTime * 0.002 ).b + 0.6 * texture2D( airNoise, at / 17.0 - waterTime * 0.003 ).a;
    float net = foamGame > 0.0
      ? texture2D( foamMap, at / 4.0 + waterTime * vec2( 0.031, 0.031 ) ).r * 0.6 + texture2D( foamMap, at.yx / 7.3 - waterTime * vec2( 0.012, 0.012 ) ).r * 0.6
      : 0.55 + 0.5 * texture2D( airNoise, at / 5.0 + waterTime * 0.01 ).a;
    float amount = edge * edge * smoothstep( - 0.35, 0.45, broad ) * mix( 1.0, 0.35, inland ) + shoreFoam;
    // Little foam shows only the threads of its net.
    foam = smoothstep( 1.0 - min( amount, 1.0 ), 1.45 - min( amount, 1.0 ) * 0.7, net + 0.12 ) * min( amount * 2.0, 1.0 ) * ${(FOAM_OPACITY * 1.5).toFixed(2)};
  }
  color = mix( color, ${vec3(FOAM_COLOR)} * light, foam );
  cover = mix( cover, 1.0, foam );
  mirror *= 1.0 - foam;

  // The colour has its share of the light already, so it is not blended once more.
  float opacity = 1.0 - ( 1.0 - cover ) * ( 1.0 - mirror );
  gl_FragColor = vec4( ( color * ( 1.0 - mirror ) + sky * mirror ) / max( opacity, 0.001 ), opacity * smoothstep( 0.0, 0.12, depth ) );
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

/** The surface of all water as tiles without gaps: the grid where the map has water,
 * large faces for tiles of open sea, and the sea around the map. Tiles of the grid tell
 * how the water falls at each vertex, which carries the waves of rivers along. */
export function waterTiles({ waterSide, water, worldSize, heightScale, heightOffset }: Pick<GroundData, 'waterSide' | 'water' | 'worldSize' | 'heightScale' | 'heightOffset'>): THREE.BufferGeometry[] {
  const cells = waterSide - 1, metres = worldSize / cells, half = worldSize / 2;
  const sea = Math.round(-heightOffset / heightScale);
  const isSea = (level: number): boolean => Math.abs(level - sea) <= 1;
  const tiles: THREE.BufferGeometry[] = [];
  const finish = (positions: number[], indices: number[], fall?: number[]): void => {
    const tile = new THREE.BufferGeometry();
    tile.setAttribute('position', new THREE.BufferAttribute(new Float32Array(positions), 3));
    if (fall) tile.setAttribute('fall', new THREE.BufferAttribute(new Float32Array(fall), 2));
    tile.setIndex(positions.length / 3 > 65_535 ? new THREE.BufferAttribute(new Uint32Array(indices), 1) : new THREE.BufferAttribute(new Uint16Array(indices), 1));
    tile.computeBoundingSphere();
    tiles.push(tile);
  };
  /** Metres per metre between two neighbours of a vertex. Zero at the edge of the water. */
  const fallBetween = (before: number, after: number): number => before === NO_WATER || after === NO_WATER || before === undefined || after === undefined ? 0 : (before - after) * heightScale / (2 * metres);
  /** A face with its middle and every border vertex, so that it meets its neighbours. */
  const fan = (border: readonly (readonly [number, number])[], middle: readonly [number, number]): void => {
    const positions = [middle[0], 0, middle[1], ...border.flatMap(([x, z]) => [x, 0, z])];
    finish(positions, border.flatMap((_, index) => [0, index + 1, (index + 1) % border.length + 1]));
  };
  for (let top = 0; top < cells; top += TILE) {
    for (let left = 0; left < cells; left += TILE) {
      const columns = Math.min(TILE, cells - left), rows = Math.min(TILE, cells - top);
      let open = true;
      for (let row = 0; row <= rows && open; row++) {
        for (let column = 0; column <= columns && open; column++) open = isSea(water[(top + row) * waterSide + left + column]!);
      }
      const place = (column: number, row: number): [number, number] => [half - (left + column) * metres, (top + row) * metres - half];
      if (open) {
        const border: [number, number][] = [];
        for (let k = 0; k < columns; k++) border.push(place(k, 0));
        for (let k = 0; k < rows; k++) border.push(place(columns, k));
        for (let k = columns; k > 0; k--) border.push(place(k, rows));
        for (let k = rows; k > 0; k--) border.push(place(0, k));
        fan(border, place(columns / 2, rows / 2));
        continue;
      }
      const positions: number[] = [], indices: number[] = [], fall: number[] = [];
      const numbers = new Int32Array((columns + 1) * (rows + 1)).fill(-1);
      const vertex = (column: number, row: number): number => {
        const slot = row * (columns + 1) + column;
        if (numbers[slot]! < 0) {
          const at = (top + row) * waterSide + left + column;
          const [x, z] = place(column, row), level = water[at]!;
          numbers[slot] = positions.length / 3;
          positions.push(x, isSea(level) ? 0 : level * heightScale + heightOffset, z);
          // The x axis of the renderer points the other way.
          fall.push(-fallBetween(water[at - 1]!, water[at + 1]!), fallBetween(water[at - waterSide]!, water[at + waterSide]!));
        }
        return numbers[slot]!;
      };
      for (let row = 0; row < rows; row++) {
        for (let column = 0; column < columns; column++) {
          const at = (top + row) * waterSide + left + column;
          if (water[at] === NO_WATER || water[at + 1] === NO_WATER || water[at + waterSide] === NO_WATER || water[at + waterSide + 1] === NO_WATER) continue;
          const [a, b, c, d] = [vertex(column, row), vertex(column + 1, row), vertex(column, row + 1), vertex(column + 1, row + 1)];
          indices.push(a, b, c, b, d, c);
        }
      }
      if (indices.length) finish(positions, indices, fall);
    }
  }
  // Four faces around the map, each with the vertices of the map's border.
  const far = half + HORIZON;
  const edge = Array.from({ length: cells + 1 }, (_, k) => half - k * metres);
  for (const [cos, sin] of [[1, 0], [0, 1], [-1, 0], [0, -1]] as const) {
    const turned = ([x, z]: readonly [number, number]): [number, number] => [x * cos - z * sin, x * sin + z * cos];
    const inner = edge.map(x => turned([x, half]));
    const positions = [...inner, turned([far, far]), turned([-far, far])].flatMap(([x, z]) => [x, 0, z]);
    const right = cells + 1, leftCorner = cells + 2, middle = cells >> 1, indices: number[] = [];
    for (let k = 0; k < cells; k++) indices.push(k, k + 1, k < middle ? right : leftCorner);
    indices.push(middle, leftCorner, right);
    finish(positions, indices);
  }
  return tiles;
}

/** Sea, lakes, and rivers. */
export class Water {
  private readonly group = new THREE.Group();
  /** Stays from one map to the next. */
  readonly material: THREE.ShaderMaterial;
  private tiles: THREE.BufferGeometry[] = [];
  private readonly time = { value: 0 };
  private readonly quality = { value: WATER_LEVELS.indexOf('high') };
  private readonly pictures: Record<'waves' | 'swell' | 'foamMap' | 'waveScale' | 'foamGame', THREE.IUniform>;
  private lastDraw = 0;

  constructor(parent: THREE.Object3D, maps: Readonly<Record<string, THREE.IUniform>>, air: { noise: THREE.IUniform; waves: THREE.IUniform }) {
    // The waves of the viewer hold slopes. Those of the game replace them.
    this.pictures = {
      waves: { value: air.waves.value }, swell: { value: air.waves.value }, foamMap: { value: null },
      waveScale: { value: new THREE.Vector2(1, 0) }, foamGame: { value: 0 },
    };
    this.material = new THREE.ShaderMaterial({
      name: 'water', vertexShader: VERTEX, fragmentShader: FRAGMENT, transparent: true, depthWrite: false, fog: true,
      uniforms: {
        fogColor: { value: new THREE.Color() }, fogDensity: { value: 0 }, fogNear: { value: 0 }, fogFar: { value: 1 },
        groundHeights: maps.groundHeights!, groundBiome: maps.groundBiome!, groundSize: maps.groundSize!, airNoise: air.noise, waterTime: this.time, waterQuality: this.quality, ...this.pictures,
      },
    });
    this.group.name = 'water';
    parent.add(this.group);
  }

  /** Show the water of a map, or none. */
  set(ground: GroundData | null): void {
    this.group.clear();
    for (const tile of this.tiles) tile.dispose();
    this.tiles = ground ? waterTiles(ground) : [];
    for (const tile of this.tiles) {
      const mesh = new THREE.Mesh(tile, this.material);
      mesh.name = 'water';
      // Before all other blended things, which stand in or above it.
      mesh.renderOrder = -10;
      mesh.matrixAutoUpdate = mesh.matrixWorldAutoUpdate = false;
      mesh.raycast = () => {};
      this.group.add(mesh);
    }
  }

  /** Use the pictures of the installed game. */
  setTextures({ waves, swell, foam }: WaterTextures): void {
    const { pictures } = this;
    pictures.waves.value = waves;
    pictures.swell.value = swell;
    pictures.foamMap.value = foam;
    // They are normal maps, whose middle is a flat surface.
    pictures.waveScale.value.set(-2, 1);
    pictures.foamGame.value = 1;
  }

  /** Change how much work the water is. The next picture shows it. */
  setQuality(quality: WaterQuality): void { this.quality.value = WATER_LEVELS.indexOf(quality); }

  set visible(value: boolean) { this.group.visible = value; }

  /** The waves move while the picture is drawn anyway, and rest with it. */
  update(): void {
    const now = performance.now() / 1000;
    this.time.value = (this.time.value + Math.min(0.05, Math.max(0, now - this.lastDraw))) % 100_000;
    this.lastDraw = now;
  }

  dispose(): void {
    this.set(null);
    this.group.removeFromParent();
    this.material.dispose();
  }
}
