// How a picture between two real ones is made. Each pixel is a ray of the camera in the
// middle. It goes through the depths of the later picture until it meets something, and
// takes the colour from there. What only the earlier picture has seen comes from that one.

/** Pixels in one step of the coarse depths. */
export const TILE = 16;

const LENS = /* glsl */`
/** Two numbers of the lens, and how the depth is stored. */
uniform vec4 depthLens;
float away( const in float depth ) { return depthLens.x / ( depth * depthLens.z + depthLens.w + depthLens.y ); }
`;

/** The depth of the world in metres. */
export const KEEP_DEPTH = /* glsl */`
uniform sampler2D depths;
${LENS}
out vec4 outColor;
void main() { outColor = vec4( away( texelFetch( depths, ivec2( gl_FragCoord.xy ), 0 ).r ), 0.0, 0.0, 1.0 ); }
`;

/** What stands in front of the world. Things that are fixed to the camera get a number
 * below zero, and their smooth edges as well. */
export const KEEP_FRONT = /* glsl */`
uniform sampler2D depths;
uniform bool fixedToCamera;
${LENS}
out vec4 outColor;
bool empty( const in ivec2 cell ) {
  float depth = texelFetch( depths, clamp( cell, ivec2( 0 ), textureSize( depths, 0 ) - 1 ), 0 ).r;
  return depth * depthLens.z + depthLens.w == - depthLens.w;
}
void main() {
  ivec2 cell = ivec2( gl_FragCoord.xy );
  if ( fixedToCamera ) {
    if ( empty( cell ) && empty( cell + ivec2( 1, 0 ) ) && empty( cell - ivec2( 1, 0 ) ) && empty( cell + ivec2( 0, 1 ) ) && empty( cell - ivec2( 0, 1 ) ) ) discard;
    outColor = vec4( -1.0 );
    return;
  }
  if ( empty( cell ) ) discard;
  outColor = vec4( away( texelFetch( depths, cell, 0 ).r ), 0.0, 0.0, 1.0 );
}
`;

/** The nearest and the farthest depth of a tile, and the way of what moves in it. */
export const TILES = /* glsl */`
uniform sampler2D depths, moves;
uniform bool moving;
out vec4 outColor;
void main() {
  ivec2 from = ivec2( gl_FragCoord.xy ) * ${TILE}, last = textureSize( depths, 0 ) - 1;
  vec4 all = vec4( 6e4, 0.0, 0.0, 0.0 );
  for ( int y = 0; y < ${TILE}; y ++ ) for ( int x = y & 1; x < ${TILE}; x += 2 ) {
    ivec2 cell = min( from + ivec2( x, y ), last );
    float depth = texelFetch( depths, cell, 0 ).r;
    if ( depth <= 0.0 ) continue;
    all.xy = vec2( min( all.x, depth ), max( all.y, depth ) );
    if ( ! moving ) continue;
    vec2 move = texelFetch( moves, cell, 0 ).rg;
    if ( dot( move, move ) > dot( all.zw, all.zw ) ) all.zw = move;
  }
  outColor = all;
}
`;

/** The same for a tile and those around it. */
export const WIDE_TILES = /* glsl */`
uniform sampler2D tiles;
out vec4 outColor;
void main() {
  ivec2 cell = ivec2( gl_FragCoord.xy ), last = textureSize( tiles, 0 ) - 1;
  vec4 all = vec4( 6e4, 0.0, 0.0, 0.0 );
  for ( int y = -1; y <= 1; y ++ ) for ( int x = -1; x <= 1; x ++ ) {
    vec4 one = texelFetch( tiles, clamp( cell + ivec2( x, y ), ivec2( 0 ), last ), 0 );
    all.xy = vec2( min( all.x, one.x ), max( all.y, one.y ) );
    if ( dot( one.zw, one.zw ) > dot( all.zw, all.zw ) ) all.zw = one.zw;
  }
  outColor = all;
}
`;

/** What moves is drawn a second time with fewer details, so some pixels at its edges have no
 * way yet. They take that of the next pixel at about the same depth. */
export const SPREAD = /* glsl */`
uniform sampler2D depths, moves, tiles;
out vec4 outColor;
void main() {
  ivec2 cell = ivec2( gl_FragCoord.xy ), last = textureSize( moves, 0 ) - 1;
  vec2 move = texelFetch( moves, cell, 0 ).rg, widest = texelFetch( tiles, cell / ${TILE}, 0 ).zw;
  outColor = vec4( move, 0.0, 1.0 );
  if ( move != vec2( 0.0 ) || widest == vec2( 0.0 ) ) return;
  float depth = texelFetch( depths, cell, 0 ).r;
  if ( depth <= 0.0 ) return;
  for ( int far = 1; far <= 9; far += far < 3 ? 1 : 2 ) for ( int way = 0; way < 8; way ++ ) {
    ivec2 there = clamp( cell + far * ivec2( ( ivec2( 0x8858, 0x2885 ) >> ( way * 2 ) & 3 ) - 1 ), ivec2( 0 ), last );
    move = texelFetch( moves, there, 0 ).rg;
    if ( move == vec2( 0.0 ) || abs( texelFetch( depths, there, 0 ).r - depth ) > depth * 0.02 + 0.1 ) continue;
    outColor.rg = move;
    return;
  }
}
`;

/** Steps along a ray at most, and pixels that a place may be off. */
const STEPS = 10, MISS = '1.0';

export const MIDDLE = /* glsl */`
uniform sampler2D colors0, colors1, depths0, depths1, moves0, moves1, tiles0, tiles1;
/** From the camera in the middle to the two real ones, and the lenses. */
uniform mat4 to0, to1;
uniform vec2 lens, lens0, lens1;
uniform bool moving0, moving1;
out vec4 outColor;

ivec2 cellOf( const in vec2 place, const in ivec2 size ) { return clamp( ivec2( ( place * 0.5 + 0.5 ) * vec2( size ) ), ivec2( 0 ), size - 1 ); }
bool inside( const in vec2 place ) { return max( abs( place.x ), abs( place.y ) ) < 1.0; }
/** The place on a ray in a real picture, and the depth there. \`near\` is one over the depth
 * in the middle. */
vec3 spot( const in vec3 way, const in vec3 shift, const in vec2 lens, const in float near ) {
  vec3 at = way + shift * near;
  float back = max( - at.z, 1e-4 );
  return vec3( lens * at.xy / back, back / near );
}
/** One over the depth in the middle, for a depth in the real picture. */
float nearOf( const in vec3 way, const in vec3 shift, const in float depth ) { return - way.z / max( depth + shift.z, 1e-3 ); }

/** A pixel next to something nearer has a part of its colour from there. */
bool pure( const in sampler2D depths, const in ivec2 cell, const in ivec2 last, const in float depth ) {
  float around = min(
    min( texelFetch( depths, min( cell + ivec2( 1, 0 ), last ), 0 ).r, texelFetch( depths, max( cell - ivec2( 1, 0 ), ivec2( 0 ) ), 0 ).r ),
    min( texelFetch( depths, min( cell + ivec2( 0, 1 ), last ), 0 ).r, texelFetch( depths, max( cell - ivec2( 0, 1 ), ivec2( 0 ) ), 0 ).r ) );
  return around > depth * 0.93 - 0.05;
}

/** Look for what the pixel at \`place\` shows. Returns its place in a real picture, and one
 * over its depth in the middle, or zero there for nothing. \`clean\` is false when the pixel
 * there is only good enough without a better one. \`side\` is -1 for the earlier
 * picture, where things have gone on by about as much as they came. */
vec3 search( const in sampler2D depths, const in sampler2D moves, const in sampler2D tiles, const in bool moving, const in mat4 to, const in vec2 lensThere, const in vec2 place, const in float side, out vec2 move, out bool clean ) {
  ivec2 size = textureSize( depths, 0 );
  vec2 pixels = vec2( size ) * 0.5;
  mat3 turn = mat3( to );
  vec3 shift = to[ 3 ].xyz, way = turn * vec3( place / lens, -1.0 ), found = vec3( 0.0 );
  vec4 tile = texelFetch( tiles, cellOf( spot( way, shift, lensThere, 1e-4 ).xy, textureSize( tiles, 0 ) ), 0 );
  bool stirs = moving && dot( tile.zw, tile.zw ) > 0.0;
  move = vec2( 0.0 );
  clean = true;
  if ( stirs ) {
    // Nothing has gone farther than the tile says, but much has gone less.
    for ( int start = 0; start < 4 && found.z == 0.0; start ++ ) {
      float part = start == 0 ? 0.0 : float( 4 - start ) / 3.0;
      vec2 there = spot( turn * vec3( ( place - side * tile.zw * 0.5 * part ) / lens, -1.0 ), shift, lensThere, 1.0 / max( tile.x, 0.05 ) ).xy;
      for ( int i = 0; i < 4; i ++ ) {
        ivec2 cell = cellOf( there, size );
        vec2 own = texelFetch( moves, cell, 0 ).rg;
        float depth = texelFetch( depths, cell, 0 ).r;
        if ( ! inside( there ) || depth <= 0.0 || dot( own, own ) == 0.0 ) break;
        vec3 ray = turn * vec3( ( place - side * own * 0.5 ) / lens, -1.0 );
        float near = nearOf( ray, shift, depth );
        vec2 next = spot( ray, shift, lensThere, near ).xy;
        float miss = length( ( next - there ) * pixels );
        there = next;
        if ( miss < ${MISS} && i > 0 ) { found = vec3( there, near ); move = own * side; break; }
      }
    }
  }
  float slack = length( shift ), first = 1.0 / max( tile.x * 0.98 - slack, 0.05 ), last = 1.0 / ( tile.y * 1.02 + slack );
  float count = clamp( ceil( length( ( spot( way, shift, lensThere, first ).xy - spot( way, shift, lensThere, last ).xy ) * pixels ) ), 1.0, ${STEPS}.0 );
  float before = 0.0;
  for ( float k = 0.0; k <= count; k ++ ) {
    vec3 at = spot( way, shift, lensThere, mix( first, last, k / count ) );
    float from = before;
    before = at.z;
    if ( ! inside( at.xy ) ) continue;
    ivec2 cell = cellOf( at.xy, size );
    float depth = texelFetch( depths, cell, 0 ).r;
    // The surface lies between this step and the one before.
    if ( depth <= 0.0 || depth > at.z * 1.01 + 0.01 || depth < from * 0.99 - 0.01 ) continue;
    float near = nearOf( way, shift, depth );
    at = spot( way, shift, lensThere, near );
    cell = cellOf( at.xy, size );
    depth = texelFetch( depths, cell, 0 ).r;
    if ( depth <= 0.0 ) continue;
    near = nearOf( way, shift, depth );
    vec3 exact = spot( way, shift, lensThere, near );
    if ( length( ( exact.xy - at.xy ) * pixels ) > ${MISS} || ! inside( exact.xy ) ) continue;
    if ( stirs ) { vec2 own = texelFetch( moves, cell, 0 ).rg; if ( dot( own, own ) > 0.0 ) continue; }
    if ( near > found.z ) {
      found = vec3( exact.xy, near );
      move = vec2( 0.0 );
      clean = pure( depths, cell, size - 1, depth );
    }
    break;
  }
  return found;
}

/** A colour for what is hidden in both pictures: that of the farthest thing close to it. */
vec4 behind( const in vec2 place ) {
  ivec2 size = textureSize( depths1, 0 ), cell = cellOf( place, size ), best = cell;
  float usual = texelFetch( depths1, cell, 0 ).r, far = usual * 1.05 + 0.1;
  for ( int ring = 3; ring <= 24 && best == cell; ring *= 2 ) for ( int way = 0; way < 8; way ++ ) {
    ivec2 there = clamp( cell + ring * ivec2( ( ivec2( 0x8858, 0x2885 ) >> ( way * 2 ) & 3 ) - 1 ), ivec2( 0 ), size - 1 );
    float depth = texelFetch( depths1, there, 0 ).r;
    if ( depth > far ) { far = depth; best = there; }
  }
  return texelFetch( colors1, best, 0 );
}

void main() {
  vec2 place = at * 2.0 - 1.0;
  ivec2 cell = cellOf( place, textureSize( depths1, 0 ) );
  if ( texelFetch( depths1, cell, 0 ).r < 0.0 ) { outColor = texelFetch( colors1, cell, 0 ); return; }
  vec2 move, moveBefore;
  bool clean, cleanBefore = false;
  vec3 later = search( depths1, moves1, tiles1, moving1, to1, lens1, place, 1.0, move, clean ), earlier = vec3( 0.0 );
  if ( later.z == 0.0 || ! clean ) earlier = search( depths0, moves0, tiles0, moving0, to0, lens0, place, -1.0, moveBefore, cleanBefore );
  if ( earlier.z > 0.0 && ( later.z == 0.0 || cleanBefore ) ) { outColor = textureLod( colors0, earlier.xy * 0.5 + 0.5, 0.0 ); return; }
  if ( later.z == 0.0 ) {
    outColor = behind( clamp( spot( mat3( to1 ) * vec3( place / lens, -1.0 ), to1[ 3 ].xyz, lens1, 1.0 / 60000.0 ).xy, -1.0, 1.0 ) );
    return;
  }
  outColor = textureLod( colors1, later.xy * 0.5 + 0.5, 0.0 );
  // Both pictures show it: the mean has less noise, and follows light that changes.
  earlier = spot( mat3( to0 ) * vec3( ( place - move * 0.5 ) / lens, -1.0 ), to0[ 3 ].xyz, lens0, later.z );
  earlier.xy += move;
  ivec2 size = textureSize( depths0, 0 ), there = cellOf( earlier.xy, size );
  float depth = texelFetch( depths0, there, 0 ).r;
  // A foot on the ground has the depth of the ground.
  vec2 own = moving0 ? texelFetch( moves0, there, 0 ).rg : vec2( 0.0 );
  if ( moving0 && ( own == vec2( 0.0 ) ) != ( move == vec2( 0.0 ) ) ) return;
  if ( inside( earlier.xy ) && depth > 0.0 && abs( depth - earlier.z ) < earlier.z * 0.03 + 0.05 && pure( depths0, there, size - 1, depth ) ) {
    outColor = mix( outColor, textureLod( colors0, earlier.xy * 0.5 + 0.5, 0.0 ), 0.5 );
  }
}
`;

/** Where the things that move by themselves have come from, against a world that stands.
 * `past` finds the place of a vertex in the picture before. */
export const movesVertex = (past: string): string => /* glsl */`
#include <batching_pars_vertex>
uniform highp sampler2D placesBefore;
uniform mat4 viewBefore;
varying vec3 vHere, vPast;
varying float vAway;
void main() {
  #include <begin_vertex>
  #include <skinning_vertex>
  vec3 past;
  ${past}
  vec4 mvPosition = viewMatrix * vec4( transformed, 1.0 );
  gl_Position = projectionMatrix * mvPosition;
  vAway = - mvPosition.z;
  vHere = ( viewBefore * vec4( transformed, 1.0 ) ).xyz;
  vPast = ( viewBefore * vec4( past, 1.0 ) ).xyz;
}
`;

/** Metres that nothing moves within one picture. Another thing has taken the place. */
const LEAP = '3.0';

export const MOVES = /* glsl */`
uniform sampler2D depths;
uniform vec2 lensBefore;
varying vec3 vHere, vPast;
varying float vAway;
void main() {
  float depth = texelFetch( depths, ivec2( gl_FragCoord.xy ), 0 ).r;
  if ( abs( vAway - depth ) > depth * 0.02 + 0.1 || distance( vHere, vPast ) > ${LEAP} || max( vHere.z, vPast.z ) > -0.05 ) discard;
  gl_FragColor = vec4( lensBefore * ( vPast.xy / - vPast.z - vHere.xy / - vHere.z ), 0.0, 1.0 );
}
`;
