// Pictures of the ground, drawn by the graphics card for a PC without the game.
//
// Each picture starts with a few sheets: noise, cells, marks, or pebbles, drawn by one
// small program for each kind. A last small program joins them into colour and shape.
// Drivers take seconds to build one large program for the same picture, and build a
// program with two outputs again at its first use, so there is one output only.
// Every sheet repeats after one tile, because the cells of its pattern do.

type Pair = readonly [x: number, y: number];

/** A pattern that fills one sheet. `period` counts cells per tile. */
export interface Sheet {
  readonly kind: 'cloud' | 'cells' | 'marks' | 'pebbles';
  /** Four patterns of noise, one per channel, or one entry for the other kinds. */
  readonly periods: readonly (number | Pair)[];
  readonly seed: number;
  /** Octaves of noise. */
  readonly octaves?: number;
  /** Bends the coordinates along the first two channels of the first sheet. */
  readonly warp?: number;
  /** Tiles that the pattern climbs along v for each tile along u, a whole number. */
  readonly shear?: number;
  /** Kind specific: jitter; or half length, half width, taper; see the programs. */
  readonly shape?: readonly [number, number, number];
  /** Share of the cells that hold a mark or a pebble. */
  readonly amount?: number;
}

const HASH = /* glsl */`
uniform vec4 periodsX;
uniform vec4 periodsY;
uniform int seed;
uniform int octaves;
uniform float warp;
uniform float shear;
uniform vec3 shape;
uniform float amount;
/** Always 1. A loop up to a uniform stays a loop, which builds much faster. */
uniform int one;
uniform sampler2D warpMap;
out vec4 outColor;

vec3 random( vec2 cell, vec2 period, int salt ) {
  uvec3 v = uvec3( uvec2( cell + 0.5 - period * floor( ( cell + 0.5 ) / period ) ), uint( salt ) ) * 1664525u + 1013904223u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  v ^= v >> 16u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  return vec3( v >> 8u ) / 16777216.0;
}
vec2 place() {
  vec2 uv = at;
  if ( warp > 0.0 ) uv += warp * texelFetch( warpMap, ivec2( gl_FragCoord.xy ), 0 ).xy;
  return uv + vec2( 0.0, shear * uv.x );
}
mat2 turn( float angle ) { float c = cos( angle ), s = sin( angle ); return mat2( c, s, -s, c ); }
`;

/** Four sums of smooth noise, each about -0.8 to 0.8. */
const CLOUD = HASH + /* glsl */`
void main() {
  vec2 uv = place();
  vec4 sum = vec4( 0.0 );
  for ( int channel = 0; channel < 4 * one; channel ++ ) {
    vec2 period = vec2( periodsX[ channel ], periodsY[ channel ] );
    float part = 1.0;
    for ( int octave = 0; octave < octaves; octave ++ ) {
      vec2 p = uv * period, i = floor( p ), f = p - i;
      vec2 w = f * f * f * ( f * ( f * 6.0 - 15.0 ) + 10.0 );
      float value = 0.0;
      for ( int corner = 0; corner < 4 * one; corner ++ ) {
        vec2 o = vec2( corner & 1, corner >> 1 );
        vec2 share = mix( 1.0 - w, w, o );
        value += share.x * share.y * dot( random( i + o, period, seed + channel * 31 + octave ).xy * 2.0 - 1.0, f - o );
      }
      sum[ channel ] += value * part;
      period *= 2.0;
      part *= 0.5;
    }
  }
  outColor = sum;
}
`;

/** Cells between scattered points: distance to the border, way from the middle, and a
 * random value. "shape.x" is how irregular they are, 0 to 1. */
const CELLS = HASH + /* glsl */`
void main() {
  vec2 period = vec2( periodsX.x, periodsY.x ), p = place() * period, i = floor( p ), f = p - i, to = vec2( 0.0 ), own = vec2( 0.0 );
  float nearest = 9.0, edge = 9.0;
  for ( int n = 0; n < 9 * one; n ++ ) {
    vec2 o = vec2( n % 3 - 1, n / 3 - 1 );
    vec2 d = o + 0.5 + ( random( i + o, period, seed ).xy - 0.5 ) * shape.x - f;
    float l = dot( d, d );
    if ( l < nearest ) { nearest = l; to = d; own = o; }
  }
  for ( int n = 0; n < 25 * one; n ++ ) {
    if ( n == 12 ) continue;
    vec2 o = own + vec2( n % 5 - 2, n / 5 - 2 );
    vec2 d = o + 0.5 + ( random( i + o, period, seed ).xy - 0.5 ) * shape.x - f;
    vec2 between = d - to;
    edge = min( edge, dot( 0.5 * ( to + d ), between ) / max( length( between ), 0.0001 ) );
  }
  outColor = vec4( edge, -to, random( i + own, period, seed + 900 ).x );
}
`;

/** Long things that lie about, one in a cell: blades, twigs, leaves. "shape" has half
 * the length and width in cells, and the taper: 0 for a stick, 1 for a leaf. Gives the
 * coverage, the places across and along from -1 to 1, and a random value. */
const MARKS = HASH + /* glsl */`
void main() {
  vec2 period = vec2( periodsX.x, periodsY.x ), p = place() * period, i = floor( p ), f = p - i;
  float soft = 1.2 * period.x / float( textureSize( warpMap, 0 ).x ), top = -1.0;
  outColor = vec4( 0.0 );
  for ( int n = 0; n < 9 * one; n ++ ) {
    vec2 o = vec2( n % 3 - 1, n / 3 - 1 );
    vec3 a = random( i + o, period, seed ), b = random( i + o, period, seed + 300 );
    if ( b.z > amount ) continue;
    vec2 d = turn( a.z * 6.2832 ) * ( f - o - a.xy );
    float along = d.x / ( shape.x * ( 0.6 + 0.4 * b.x ) );
    if ( abs( along ) >= 1.0 ) continue;
    d.y += ( b.y - 0.5 ) * shape.x * mix( 0.15, 0.8, shape.z ) * along * along;
    float width = shape.y * ( 0.7 + 0.3 * b.y ) * mix( 1.0, 1.0 - along * along, shape.z );
    float on = clamp( ( width - abs( d.y ) ) / soft, 0.0, 1.0 );
    float order = fract( b.z * 57.0 );
    if ( on > 0.0 && order > top ) { top = order; outColor = vec4( on, d.y / max( width, 0.0001 ), along, b.x ); }
  }
}
`;

/** Loose pebbles: height above the ground in cells, two random values, and the
 * distance from the middle. "shape" has the least size, the range of sizes, and how
 * angular they are. */
const PEBBLES = HASH + /* glsl */`
void main() {
  vec2 period = vec2( periodsX.x, periodsY.x ), p = place() * period, i = floor( p ), f = p - i;
  outColor = vec4( 0.0, 0.0, 0.0, 1.0 );
  for ( int n = 0; n < 9 * one; n ++ ) {
    vec2 o = vec2( n % 3 - 1, n / 3 - 1 );
    vec3 a = random( i + o, period, seed ), b = random( i + o, period, seed + 300 );
    if ( b.x > amount ) continue;
    vec2 d = turn( a.z * 6.2832 ) * ( f - o - a.xy );
    d.y *= 1.15 + 0.7 * b.y;
    float angle = atan( d.y, d.x ), size = shape.x + shape.y * b.z * b.z;
    float far = length( d ) / size * ( 1.0 + shape.z * ( 0.6 * sin( angle * 3.0 + a.x * 20.0 ) + 0.4 * sin( angle * 5.0 + a.y * 20.0 ) ) );
    float bulge = sqrt( max( 1.0 - far * far, 0.0 ) ) * size;
    if ( bulge > outColor.x ) outColor = vec4( bulge, b.x / amount, b.y, far );
  }
}
`;

export const SHEET_SHADERS: Readonly<Record<Sheet['kind'], string>> = { cloud: CLOUD, cells: CELLS, marks: MARKS, pebbles: PEBBLES };

/** Most sheets of one picture. */
export const MAX_SHEETS = 8;

const JOIN = /* glsl */`
uniform sampler2D sheets[ ${MAX_SHEETS} ];
/** 0 for the colour, 1 for the shape. */
uniform int part;
out vec4 outColor;
vec3 color = vec3( 0.0 );
float height = 0.5;
float smoothness = 0.03;
float coverage = 1.0;
#define SHEET( n ) texelFetch( sheets[ n ], ivec2( gl_FragCoord.xy ), 0 )
#define RGB( r, g, b ) pow( vec3( r, g, b ) / 255.0, vec3( 2.2 ) )
float vary( float value, float salt ) { return fract( value * 97.31 * salt + salt ); }
float grit() {
  uvec2 q = uvec2( gl_FragCoord.xy ) * uvec2( 1597334677u, 3812015801u );
  return float( ( ( q.x ^ q.y ) * 1597334677u ) >> 8u ) / 16777216.0;
}
void finish() {
  float wide = floor( clamp( height, 0.0, 1.0 ) * 65535.0 + 0.5 );
  outColor = part == 0 ? vec4( pow( clamp( color, 0.0, 1.0 ), vec3( 1.0 / 2.2 ) ), coverage )
    : vec4( floor( wide / 256.0 ) / 255.0, mod( wide, 256.0 ) / 255.0, smoothness, 1.0 );
}
`;

/** A picture: its sheets and the program that joins them. */
export interface Picture {
  readonly sheets: readonly Sheet[];
  readonly join: string;
}

const DIRT: Picture = {
  sheets: [
    { kind: 'cloud', periods: [3, 40, 7, 90], octaves: 4, seed: 1 },
    { kind: 'pebbles', periods: [96], shape: [0.16, 0.3, 0.2], amount: 0.5, seed: 100 },
    { kind: 'pebbles', periods: [44], shape: [0.14, 0.3, 0.2], amount: 0.3, seed: 101 },
    { kind: 'pebbles', periods: [16], shape: [0.10, 0.3, 0.2], amount: 0.2, seed: 102 },
  ],
  join: /* glsl */`
void pebble( vec4 stone, float cell, float fine ) {
  float on = smoothstep( 1.0, 0.8, stone.w );
  height += stone.x * cell - 0.02 * on;
  vec3 tone = mix( RGB( 122.0, 114.0, 96.0 ), RGB( 168.0, 160.0, 140.0 ), stone.y );
  color = mix( color, tone * ( 1.0 + 0.5 * fine ) * ( 0.8 + 0.3 * stone.x / 0.4 ), on * 0.85 );
  smoothness = mix( smoothness, 0.07, on );
}
void main() {
  vec4 noise = SHEET( 0 );
  height = 0.40 + 0.22 * noise.x + 0.10 * noise.y + 0.05 * noise.w;
  color = RGB( 122.0, 114.0, 91.0 ) * ( 1.0 + 0.28 * noise.x + 0.5 * noise.y + 0.3 * noise.w );
  color = mix( color, RGB( 148.0, 136.0, 110.0 ), clamp( noise.z * 1.6, 0.0, 1.0 ) * 0.6 );
  pebble( SHEET( 1 ), 0.10, noise.w );
  pebble( SHEET( 2 ), 0.22, noise.w );
  pebble( SHEET( 3 ), 0.6, noise.w );
  finish();
}
`,
};

const SNOW: Picture = {
  sheets: [
    { kind: 'cloud', periods: [3, 3, 5, 9], octaves: 3, seed: 1 },
    { kind: 'cloud', periods: [3, 6, 90, 24], octaves: 4, warp: 0.05, seed: 40 },
  ],
  join: /* glsl */`
void main() {
  vec4 noise = SHEET( 1 );
  float soft = smoothstep( -0.1, 0.5, noise.y ), grain = grit();
  height = 0.36 + 0.32 * noise.x + 0.2 * soft + 0.03 * noise.w + 0.012 * noise.z;
  color = RGB( 206.0, 208.0, 209.0 ) * ( 0.98 + 0.07 * noise.x + 0.03 * soft + 0.03 * noise.z + 0.02 * grain );
  smoothness = 0.12 + 0.1 * soft + 0.12 * step( 0.985, grain );
  finish();
}
`,
};

const SAND: Picture = {
  sheets: [
    { kind: 'cloud', periods: [4, 4, 5, 128], octaves: 3, seed: 1 },
    { kind: 'cloud', periods: [3, [7, 15], [11, 7], 48], octaves: 3, warp: 0.07, seed: 40 },
    { kind: 'pebbles', periods: [64], shape: [0.08, 0.22, 0.25], amount: 0.12, seed: 80 },
  ],
  join: /* glsl */`
void main() {
  vec4 noise = SHEET( 0 ), bumps = SHEET( 1 ), bit = SHEET( 2 );
  // Ridges with a sharp crest, as wind and feet leave them.
  float wave = 1.0 - 2.4 * abs( bumps.y ) + 0.5 * bumps.z;
  wave *= smoothstep( -0.5, 0.2, noise.z );
  height = 0.42 + 0.2 * bumps.x + 0.17 * wave + 0.06 * bumps.w + 0.03 * noise.w;
  color = RGB( 167.0, 160.0, 144.0 ) * ( 0.92 + 0.12 * wave + 0.12 * bumps.x + 0.10 * bumps.w + 0.32 * noise.w );
  float on = smoothstep( 1.0, 0.75, bit.w );
  height += bit.x * 0.14;
  color = mix( color, mix( RGB( 92.0, 84.0, 70.0 ), RGB( 216.0, 212.0, 202.0 ), step( 0.4, bit.y ) ), on * 0.8 );
  smoothness = 0.05 + 0.03 * wave + 0.1 * on;
  finish();
}
`,
};

const ROCK: Picture = {
  sheets: [
    { kind: 'cloud', periods: [6, 6, 3, 34], octaves: 5, seed: 1 },
    { kind: 'cells', periods: [[9, 7]], shape: [0.95, 0, 0], shear: 1, warp: 0.02, seed: 10 },
    { kind: 'cells', periods: [[21, 15]], shape: [0.95, 0, 0], shear: 1, warp: 0.015, seed: 20 },
    { kind: 'cells', periods: [44], shape: [0.95, 0, 0], warp: 0.01, seed: 30 },
    { kind: 'pebbles', periods: [70], shape: [0.2, 0.3, 0.3], amount: 0.95, seed: 40 },
    { kind: 'cells', periods: [[14, 60]], shape: [0.9, 0, 0], shear: 1, warp: 0.03, seed: 50 },
  ],
  join: /* glsl */`
/** A tilted slab: height of its face. */
float slab( vec4 cell, float rise, float tilt ) {
  return cell.w * rise + dot( cell.yz, vec2( vary( cell.w, 1.0 ), vary( cell.w, 2.0 ) ) - vec2( 0.5, 0.15 ) ) * tilt;
}
void main() {
  vec4 noise = SHEET( 0 ), a = SHEET( 1 ), b = SHEET( 2 ), c = SHEET( 3 ), rubble = SHEET( 4 ), bed = SHEET( 5 );
  float worn = 0.05 * noise.w + 0.10 * noise.y;
  float ha = slab( a, 0.55, 0.55 ) - 0.10 * smoothstep( 0.05, 0.0, a.x );
  float hb = 0.04 + slab( b, 0.50, 0.42 ) - 0.08 * smoothstep( 0.07, 0.0, b.x );
  float hc = 0.10 + slab( c, 0.34, 0.26 ) - 0.05 * smoothstep( 0.09, 0.0, c.x );
  float face = max( ha, max( hb, hc ) );
  float id = face == ha ? a.w : face == hb ? b.w : c.w;
  float layer = ( bed.w - 0.5 ) * 0.05;
  height = 0.16 + face + worn + layer + 0.12 * noise.z;
  float ground = 0.38 + 0.12 * noise.z + 0.16 * noise.x + 0.28 * rubble.x + 0.05 * noise.w;
  float low = smoothstep( -0.02, 0.05, ground - height );
  color = mix( RGB( 104.0, 110.0, 117.0 ), RGB( 172.0, 177.0, 180.0 ), vary( id, 3.0 ) );
  color = mix( color, RGB( 164.0, 150.0, 134.0 ), step( 0.88, vary( id, 4.0 ) ) * 0.55 );
  color *= 0.88 + 0.55 * noise.w + 0.4 * noise.y + 2.2 * layer;
  vec3 dirt = mix( RGB( 104.0, 98.0, 90.0 ), RGB( 156.0, 152.0, 144.0 ), rubble.y ) * ( 0.6 + 1.1 * rubble.x + 0.5 * noise.w );
  color = mix( color, dirt, low );
  height = max( height, ground );
  smoothness = mix( 0.035, 0.012, low );
  finish();
}
`,
};

const GRASS: Picture = {
  sheets: [
    { kind: 'cloud', periods: [3, 9, 52, 130], octaves: 4, seed: 1 },
    { kind: 'marks', periods: [118], shape: [0.9, 0.16, 0.7], amount: 1, seed: 20 },
    { kind: 'marks', periods: [102], shape: [0.9, 0.14, 0.7], amount: 1, seed: 27 },
    { kind: 'marks', periods: [90], shape: [0.95, 0.12, 0.7], amount: 1, seed: 34 },
    { kind: 'marks', periods: [74], shape: [0.95, 0.10, 0.8], amount: 0.8, seed: 41 },
    { kind: 'marks', periods: [27], shape: [0.95, 0.045, 0.5], amount: 0.22, seed: 48 },
    { kind: 'marks', periods: [31], shape: [0.36, 0.13, 1], amount: 0.16, warp: 0.01, seed: 55 },
  ],
  join: /* glsl */`
void blade( vec4 mark, float level, vec3 tone ) {
  float round_ = 1.0 - mark.y * mark.y;
  color = mix( color, tone * ( 0.72 + 0.28 * round_ ), mark.x );
  height = mix( height, height * 0.35 + level + 0.05 * round_, mark.x );
}
vec3 moss( float id, float level, vec4 noise ) {
  vec3 tone = mix( RGB( 120.0, 112.0, 74.0 ), RGB( 166.0, 148.0, 108.0 ), id );
  tone = mix( tone, RGB( 116.0, 122.0, 68.0 ), step( 0.5, vary( id, 1.0 ) ) * 0.7 );
  return tone * level * ( 1.0 + 0.45 * noise.y + 0.3 * noise.x + 0.5 * noise.z );
}
void main() {
  vec4 noise = SHEET( 0 ), a = SHEET( 1 ), b = SHEET( 2 ), c = SHEET( 3 ), d = SHEET( 4 ), straw = SHEET( 5 ), leaf = SHEET( 6 );
  height = 0.26 + 0.14 * noise.x + 0.14 * noise.y + 0.22 * noise.z + 0.10 * noise.w;
  color = RGB( 112.0, 100.0, 70.0 ) * ( 0.9 + 0.9 * noise.z + 0.5 * noise.w );
  blade( a, 0.22, moss( a.w, 0.72, noise ) );
  blade( b, 0.27, moss( b.w, 0.86, noise ) );
  blade( c, 0.32, moss( c.w, 1.02, noise ) );
  // Longer blades stand in patches.
  d.x *= smoothstep( -0.1, 0.15, noise.y );
  blade( d, 0.37, moss( d.w, 1.2, noise ) );
  straw.x *= smoothstep( -0.05, 0.12, noise.y + 0.5 * noise.x );
  blade( straw, 0.42, RGB( 186.0, 166.0, 134.0 ) );
  leaf.x *= smoothstep( 0.0, 0.1, noise.y );
  blade( leaf, 0.44, mix( RGB( 176.0, 140.0, 112.0 ), RGB( 168.0, 168.0, 140.0 ), leaf.w ) );
  height += 0.10 * noise.y;
  smoothness = 0.010 + 0.006 * height;
  finish();
}
`,
};

const FOREST: Picture = {
  sheets: [
    { kind: 'cloud', periods: [3, 11, 60, 128], octaves: 4, seed: 1 },
    { kind: 'marks', periods: [32], shape: [0.42, 0.17, 1], amount: 0.9, seed: 20 },
    { kind: 'marks', periods: [28], shape: [0.42, 0.18, 1], amount: 0.75, seed: 27 },
    { kind: 'marks', periods: [24], shape: [0.95, 0.04, 0.3], amount: 0.8, seed: 34 },
    { kind: 'marks', periods: [23], shape: [0.44, 0.19, 1], amount: 0.5, seed: 41 },
    { kind: 'marks', periods: [13], shape: [0.98, 0.036, 0.25], amount: 0.75, seed: 48 },
    { kind: 'marks', periods: [6], shape: [0.98, 0.04, 0.2], amount: 0.7, warp: 0.012, seed: 55 },
  ],
  join: /* glsl */`
void lay( vec4 mark, float level, vec3 tone, float bulge ) {
  float round_ = 1.0 - mark.y * mark.y;
  color = mix( color, tone * ( 0.7 + 0.3 * round_ ), mark.x );
  height = mix( height, height * 0.3 + level + bulge * round_, mark.x );
}
vec3 leaf( vec4 mark, float level, vec4 noise ) {
  vec3 tone = mix( RGB( 104.0, 90.0, 78.0 ), RGB( 156.0, 142.0, 126.0 ), mark.w );
  tone = mix( tone, RGB( 176.0, 150.0, 84.0 ), step( 0.95, vary( mark.w, 1.0 ) ) );
  tone = mix( tone, RGB( 98.0, 112.0, 70.0 ), step( 0.95, vary( mark.w, 2.0 ) ) );
  tone *= 1.0 - 0.3 * smoothstep( 0.14, 0.0, abs( mark.y ) );
  return tone * level * ( 1.0 + 0.6 * noise.z + 0.4 * noise.w );
}
void main() {
  vec4 noise = SHEET( 0 ), a = SHEET( 1 ), b = SHEET( 2 ), twigA = SHEET( 3 ), c = SHEET( 4 ), twigB = SHEET( 5 ), stick = SHEET( 6 );
  height = 0.24 + 0.14 * noise.x + 0.16 * noise.y + 0.24 * noise.z + 0.1 * noise.w;
  color = RGB( 92.0, 82.0, 72.0 ) * ( 0.95 + 1.1 * noise.z + 0.8 * noise.w );
  lay( a, 0.18, leaf( a, 0.74, noise ), 0.05 );
  lay( b, 0.24, leaf( b, 0.90, noise ), 0.05 );
  lay( twigA, 0.27, mix( RGB( 106.0, 96.0, 86.0 ), RGB( 150.0, 142.0, 134.0 ), twigA.w ), 0.08 );
  lay( c, 0.31, leaf( c, 1.05, noise ), 0.05 );
  lay( twigB, 0.34, mix( RGB( 112.0, 102.0, 92.0 ), RGB( 164.0, 156.0, 148.0 ), twigB.w ), 0.12 );
  vec3 bark = mix( RGB( 112.0, 104.0, 96.0 ), RGB( 160.0, 154.0, 148.0 ), stick.w ) * ( 1.0 + 0.9 * noise.w + 0.5 * noise.z );
  lay( stick, 0.40, bark, 0.26 );
  smoothness = 0.012 + 0.012 * height;
  finish();
}
`,
};

const STONES: Picture = {
  sheets: [
    { kind: 'cloud', periods: [9, 9, 4, 44], octaves: 5, seed: 1 },
    { kind: 'cells', periods: [[9, 11]], shape: [0.95, 0, 0], warp: 0.016, seed: 10 },
    { kind: 'cells', periods: [[19, 23]], shape: [0.95, 0, 0], warp: 0.012, seed: 20 },
    { kind: 'cells', periods: [46], shape: [0.95, 0, 0], warp: 0.008, seed: 30 },
    { kind: 'pebbles', periods: [84], shape: [0.2, 0.3, 0.3], amount: 0.95, seed: 40 },
    { kind: 'cloud', periods: [5, 60, 3, 128], octaves: 4, seed: 70 },
  ],
  join: /* glsl */`
vec4 noise;
void block( vec4 cell, float share, float base, float size, float tilt ) {
  if ( vary( cell.w, 5.0 ) > share ) return;
  float gap = 0.03 + 0.07 * cell.w + 0.05 * noise.w;
  float on = smoothstep( gap, gap + 0.03, cell.x );
  float bevel = smoothstep( gap, gap + 0.14, cell.x );
  vec2 lean = vec2( vary( cell.w, 1.0 ), vary( cell.w, 2.0 ) ) - 0.5;
  float top = base + size * ( 0.3 + 0.7 * cell.w ) + 0.10 * bevel * size / 0.3 + dot( cell.yz, lean ) * tilt + 0.05 * noise.w + 0.05 * noise.y;
  vec3 tone = mix( RGB( 102.0, 109.0, 113.0 ), RGB( 150.0, 157.0, 160.0 ), vary( cell.w, 3.0 ) );
  tone = mix( tone, RGB( 138.0, 136.0, 128.0 ), step( 0.78, vary( cell.w, 4.0 ) ) * 0.6 );
  tone *= 0.82 + 0.2 * bevel + 0.5 * noise.w + 0.3 * noise.y;
  color = mix( color, tone, on );
  height = mix( height, top, on );
  smoothness = mix( smoothness, 0.05, on );
}
void main() {
  noise = SHEET( 0 );
  vec4 more = SHEET( 5 ), bed = SHEET( 4 );
  height = 0.10 + 0.28 * bed.x + 0.08 * noise.w + 0.08 * noise.z;
  color = mix( RGB( 104.0, 102.0, 94.0 ), RGB( 146.0, 147.0, 142.0 ), bed.y ) * ( 0.62 + 1.1 * bed.x + 0.4 * noise.w );
  block( SHEET( 3 ), 0.55, 0.14, 0.16, 0.12 );
  block( SHEET( 2 ), 0.55, 0.20, 0.26, 0.26 );
  block( SHEET( 1 ), 0.50, 0.26, 0.34, 0.42 );
  // Moss and grass settle in the hollows.
  float moss = smoothstep( 0.05, 0.3, more.x + 0.3 * noise.z ) * smoothstep( 0.46, 0.28, height + 0.12 * more.y );
  color = mix( color, RGB( 98.0, 112.0, 76.0 ) * ( 0.95 + 1.0 * more.y + 0.8 * more.w ), moss * 0.85 );
  height += moss * ( 0.05 + 0.10 * more.y );
  color *= 1.0 + 0.15 * more.z;
  finish();
}
`,
};

const GRAVEL: Picture = {
  sheets: [
    { kind: 'cloud', periods: [3, 100, 8, 40], octaves: 4, seed: 1 },
    { kind: 'cells', periods: [104], shape: [0.9, 0, 0], seed: 10 },
    { kind: 'pebbles', periods: [66], shape: [0.3, 0.2, 0.14], amount: 0.9, seed: 20 },
    { kind: 'pebbles', periods: [38], shape: [0.28, 0.22, 0.14], amount: 0.75, seed: 30 },
    { kind: 'pebbles', periods: [21], shape: [0.28, 0.2, 0.12], amount: 0.6, seed: 40 },
    { kind: 'pebbles', periods: [12], shape: [0.22, 0.2, 0.1], amount: 0.45, seed: 50 },
  ],
  join: /* glsl */`
vec4 noise;
vec3 tone( float a, float b ) {
  vec3 stone = mix( RGB( 114.0, 120.0, 115.0 ), RGB( 184.0, 187.0, 178.0 ), a );
  return mix( stone, RGB( 150.0, 137.0, 120.0 ), step( 0.85, b ) * 0.7 );
}
void pebble( vec4 stone, float base, float cell ) {
  float on = smoothstep( 1.0, 0.92, stone.w );
  float lit = 1.0 - stone.w * stone.w;
  float top = base + stone.x * cell + 0.03 * noise.w;
  color = mix( color, tone( stone.y, stone.z ) * ( 0.68 + 0.4 * lit ) * ( 1.0 + 0.5 * noise.y + 0.3 * noise.w ), on );
  height = mix( height, top, on );
  smoothness = mix( smoothness, 0.025 + 0.03 * stone.y, on );
}
void main() {
  noise = SHEET( 0 );
  vec4 fine = SHEET( 1 );
  float dome = smoothstep( 0.0, 0.4, fine.x );
  height = 0.10 + 0.10 * dome;
  color = tone( fine.w, vary( fine.w, 1.0 ) ) * ( 0.55 + 0.6 * dome );
  float heap = 0.18 * noise.z;
  pebble( SHEET( 2 ), 0.12, 0.26 );
  pebble( SHEET( 3 ), 0.13, 0.46 );
  vec4 large = SHEET( 4 ), huge = SHEET( 5 );
  if ( noise.z > -0.12 ) pebble( large, 0.12, 0.8 );
  if ( noise.z > -0.05 ) pebble( huge, 0.12, 1.25 );
  height += heap * 0.5 + 0.08 * noise.x;
  color *= 1.0 + 0.16 * noise.x;
  finish();
}
`,
};

/** In the order of the layers. */
export const LAYER_PICTURES: readonly Picture[] = [DIRT, SNOW, SAND, ROCK, GRASS, FOREST, STONES, GRAVEL];

/** The road from edge to edge, twice as long as wide. */
export const ROAD_PICTURE: Picture = {
  sheets: [
    { kind: 'cloud', periods: [[7, 14], [9, 18], [4, 8], [110, 220]], octaves: 4, seed: 1 },
    { kind: 'cloud', periods: [[2, 4], [5, 10], [34, 68], [14, 28]], octaves: 4, seed: 40 },
    { kind: 'cells', periods: [[11, 22]], shape: [0.95, 0, 0], warp: 0.014, seed: 21 },
    { kind: 'cells', periods: [[4, 8]], shape: [0.95, 0, 0], warp: 0.035, seed: 51 },
    { kind: 'cells', periods: [[13, 26]], shape: [0.95, 0, 0], warp: 0.022, seed: 52 },
    { kind: 'cloud', periods: [[60, 120], [5, 10], [4, 8], [3, 6]], octaves: 3, seed: 90 },
  ],
  join: /* glsl */`
void main() {
  vec4 noise = SHEET( 0 ), more = SHEET( 1 ), spot = SHEET( 2 ), wide = SHEET( 3 ), thin = SHEET( 4 ), last = SHEET( 5 );
  float grain = grit(), fine = noise.w, side = min( at.x, 1.0 - at.x );
  color = RGB( 88.0, 87.0, 85.0 ) * ( 0.80 + 0.42 * grain + 0.6 * fine + 0.25 * more.x );
  // Worn spots where the smooth tar shows.
  float tar = smoothstep( 0.16, 0.22, spot.x + 0.14 * fine ) * step( spot.w, 0.3 );
  tar = max( tar, smoothstep( 0.22, 0.3, noise.z ) );
  color = mix( color, RGB( 73.0, 73.0, 74.0 ) * ( 0.92 + 0.16 * grain ), tar * 0.75 );
  height = 0.6 + 0.10 * grain * ( 1.0 - 0.8 * tar ) + 0.06 * more.x;
  smoothness = 0.34 + 0.08 * tar + 0.1 * fine;
  // Cracks, more of them towards the edges.
  float worn = smoothstep( 0.35, 0.02, side );
  float crack = smoothstep( 0.010, 0.0, wide.x ) * smoothstep( -0.3, 0.15, last.y + 0.5 * worn );
  crack = max( crack, 0.7 * smoothstep( 0.022, 0.0, thin.x ) * smoothstep( 0.0, 0.3, last.z + 0.35 * worn - 0.05 ) );
  height -= 0.4 * crack;
  smoothness *= 1.0 - 0.9 * crack;
  color = mix( color, RGB( 62.0, 59.0, 54.0 ), crack * 0.75 );
  // White lines that lost most of their paint.
  float line = smoothstep( 0.012, 0.009, abs( side - 0.075 ) ) * step( fract( at.y * 22.0 ), 0.72 );
  line *= smoothstep( 0.05, -0.08, more.z - 0.02 + 0.4 * last.w ) * ( 1.0 - crack );
  color = mix( color, RGB( 172.0, 171.0, 165.0 ) * ( 0.85 + 0.2 * grain ), line * 0.8 );
  // Dirt that the traffic pushed aside.
  float dust = smoothstep( 0.062, 0.02, side + 0.05 * more.w );
  color = mix( color, RGB( 122.0, 113.0, 95.0 ) * ( 0.8 + 0.3 * grain + 0.5 * fine ), dust * 0.9 );
  smoothness = mix( smoothness, 0.05, dust );
  height = mix( height, 0.5 + 0.2 * grain + 0.2 * fine, dust );
  coverage = smoothstep( 0.0, 0.012, side - 0.012 + 0.018 * last.x );
  finish();
}
`,
};

/** The program that joins the sheets of a picture. */
export const joinShader = (picture: Picture): string => JOIN + picture.join;

/** Turns colour and shape into the packing of the game. */
export const FINISH_SHADER = /* glsl */`
uniform sampler2D colorMap;
uniform sampler2D shapeMap;
/** Height of the shape in texels. */
uniform float relief;
/** Factor for the colour. */
uniform vec3 balance;
/** Added to the height. */
uniform float lift;
/** 0 colour with normal x, 1 smoothness, height, occlusion with normal y, 2 the
 * road's colour, 3 its surface. */
uniform int part;
uniform int one;
out vec4 outColor;
float level( ivec2 p ) {
  ivec2 sides = textureSize( shapeMap, 0 );
  vec2 wide = texelFetch( shapeMap, ( p + sides ) % sides, 0 ).rg;
  return ( wide.r * 65280.0 + wide.g * 255.0 ) / 65535.0;
}
void main() {
  ivec2 p = ivec2( gl_FragCoord.xy );
  vec4 painted = texelFetch( colorMap, p, 0 );
  float here = level( p ), smoothness = texelFetch( shapeMap, p, 0 ).b;
  vec2 rise = vec2( 0.0 );
  for ( int i = 0; i < 9 * one; i ++ ) {
    ivec2 o = ivec2( i % 3 - 1, i / 3 - 1 );
    float l = level( p + o );
    rise += vec2( o ) * l * ( o.x == 0 || o.y == 0 ? 0.25 : 0.125 );
  }
  vec3 normal = normalize( vec3( -rise * relief, 1.0 ) );
  float shade = 0.0;
  for ( int i = 0; i < 24 * one; i ++ ) {
    float reach = i < 8 ? 2.0 : i < 16 ? 6.0 : 16.0;
    float angle = float( i ) * 0.7854 + reach;
    float above = level( p + ivec2( round( vec2( cos( angle ), sin( angle ) ) * reach ) ) ) - here;
    shade += clamp( above * relief / reach, 0.0, 1.2 );
  }
  float open = clamp( 1.0 - shade / 22.0, 0.0, 1.0 );
  vec3 light = pow( painted.rgb, vec3( 2.2 ) ) * balance;
  if ( part == 0 ) outColor = vec4( light, normal.x * 0.5 + 0.5 );
  else if ( part == 1 ) outColor = vec4( smoothness, here + lift, open, normal.y * 0.5 + 0.5 );
  else if ( part == 2 ) outColor = vec4( light, painted.a );
  else outColor = vec4( normal.xy * 0.5 + 0.5, smoothness, open );
}
`;
