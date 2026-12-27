import * as THREE from 'three';
import { ATMOSPHERE_GLSL } from '../world/atmosphere.ts';
import { IN_FRONT } from './smokeOrder.ts';
import type { ParticleLook } from './effectFile.ts';
import type { TextureUse } from '../localFiles.ts';

// One shader draws every particle that has no mesh. Its numbers come from a texture
// with TEXELS texels for each particle, so all of them share one draw range.

/** Texels of a particle: middle and brightness, half of the width and how fast it
 * fades at a surface, half of the height, colour, place in the picture, surface. */
export const TEXELS = 6;
/** Texels in a row of the texture. */
export const ROW = 1020;

/** How the shader paints. */
export const PAINT = { lit: 0, plain: 1, add: 2, smoke: 3, blood: 4, lamp: 5, flat: 6 } as const;

/** Shaders of the game that bend the picture behind them. The viewer cannot. */
const BENDING = /^Refraction|Distortion/;
const ADDING = /Add|_MainTex/;

/** How the game's shader paints, or null for one that the viewer leaves out. */
export function paintOf(look: ParticleLook): number | null {
  const { shader } = look;
  if (BENDING.test(shader)) return null;
  // Other shaders can still have the light maps of an earlier one in their file.
  if (look.lightMaps && shader.includes('6-Point')) return PAINT.smoke;
  if (ADDING.test(shader)) return PAINT.add;
  if (shader.startsWith('FXVille Blood')) return PAINT.blood;
  return shader.startsWith('Explosions') || shader.includes('Alpha Blend') ? PAINT.plain : PAINT.lit;
}

/** The pictures that a look needs before it can be drawn. */
export function picturesOf(look: ParticleLook): readonly TextureUse[] {
  const paint = paintOf(look);
  if (paint === null || !look.map) return [];
  return paint === PAINT.smoke ? [look.map, ...look.glowMap ? [look.glowMap] : [], ...look.lightMaps ?? []] : [look.map];
}

const VERTEX = /* glsl */`
uniform highp sampler2D particles;
varying vec2 vUv;
varying vec2 vCorner;
varying vec4 vColor;
varying float vGlow;
varying float vSurface;
flat varying vec3 vRight;
flat varying vec3 vUp;
flat varying vec3 vFront;
#include <common>
#include <fog_pars_vertex>
vec4 number( int texel ) { return texelFetch( particles, ivec2( texel % ${ROW}, texel / ${ROW} ), 0 ); }
void main() {
  int first = ( gl_VertexID / 4 ) * ${TEXELS};
  int turn = gl_VertexID % 4;
  vCorner = vec2( turn == 1 || turn == 2 ? 1.0 : -1.0, turn >= 2 ? 1.0 : -1.0 );
  vec4 middle = number( first ), right = number( first + 1 ), up = number( first + 2 ), frame = number( first + 4 ), surface = number( first + 5 );
  vec3 place = middle.xyz + right.xyz * vCorner.x + up.xyz * vCorner.y;
  vUv = frame.xy + frame.zw * ( vCorner * 0.5 + 0.5 );
  vColor = number( first + 3 );
  vGlow = middle.w;
  // How far the picture is in front of the surface, in the length over which it fades.
  // A large picture whose middle is on the wall must not vanish.
  vSurface = right.w > 0.0 && dot( surface.xyz, surface.xyz ) > 0.0 ? ( dot( surface.xyz, place ) - surface.w + length( up.xyz ) * 0.6 ) * right.w : 1.0;
  // A mirrored picture gets its light from the other side.
  vRight = normalize( right.xyz ) * ( frame.z < 0.0 ? -1.0 : 1.0 );
  vUp = normalize( up.xyz ) * ( frame.w < 0.0 ? -1.0 : 1.0 );
  vFront = normalize( cross( right.xyz, up.xyz ) );
  if ( dot( vFront, cameraPosition - middle.xyz ) < 0.0 ) vFront = - vFront;
  vec4 mvPosition = viewMatrix * vec4( place, 1.0 );
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}
`;

const FRAGMENT = /* glsl */`
uniform sampler2D map;
uniform sampler2D glowMap;
uniform sampler2D lightAbove;
uniform sampler2D lightBelow;
uniform vec4 tint;
uniform vec4 mask;
uniform float cutoff;
uniform int paint;
varying vec2 vUv;
varying vec2 vCorner;
varying vec4 vColor;
varying float vGlow;
varying float vSurface;
flat varying vec3 vRight;
flat varying vec3 vUp;
flat varying vec3 vFront;
#include <common>
#include <fog_pars_fragment>
${ATMOSPHERE_GLSL}
const vec3 GROUND = vec3( 0.36, 0.33, 0.27 ) * 2.5;
/** How much of each colour behind it the picture covers, and how much smoke it is. Only
 * the small picture of \`SmokeLayer\` keeps them. */
layout( location = 1 ) out highp vec4 covers;
layout( location = 2 ) out highp vec4 smoke;
/** The large smoke in front of some places in the order, and the place of this draw. */
uniform sampler2D before;
uniform vec2 scale;
uniform int place;
float shown() { return place < 0 ? 1.0 : 1.0 - textureLod( before, gl_FragCoord.xy * scale, 0.0 )[ place ]; }
/** Light of one direction on smoke whose picture knows six of them. */
float six( vec3 from, vec3 above, vec3 below ) {
  vec3 at = vec3( dot( from, vRight ), dot( from, vUp ), dot( from, vFront ) );
  vec3 share = at * at;
  return ( at.x > 0.0 ? above.g : below.r ) * share.x + ( at.y > 0.0 ? above.r : below.g ) * share.y + ( at.z > 0.0 ? above.b : below.b ) * share.z;
}
void main() {
  if ( paint == ${PAINT.lamp} ) {
    // Light makes a surface brighter by a factor, here for the colours of the picture.
    float far = min( dot( vCorner, vCorner ), 1.0 );
    gl_FragColor = vec4( pow( 1.0 + vColor.rgb * ( 1.0 - far ) * ( 1.0 - far ) / ( 1.0 + 6.0 * far ), vec3( 1.0 / 2.2 ) ) - 1.0, 0.0 ) * shown();
    covers = smoke = vec4( 0.0 );
    return;
  }
  vec2 across = dFdx( vUv ), down = dFdy( vUv );
  vec4 picture = texture2D( map, vUv );
  if ( paint == ${PAINT.blood} ) picture = vec4( vec3( 1.0 ), clamp( dot( picture, mask ), 0.0, 1.0 ) );
  vec4 color = picture * vColor * tint;
  bool adds = paint == ${PAINT.add};
  // Most of a picture is empty, and nothing below would make it show.
  if ( adds ? max( max( color.r, color.g ), color.b ) * color.a < 0.0001 : color.a < 0.0015 ) discard;
  if ( cutoff > 0.0 ) {
    if ( color.a < cutoff ) discard;
    color.a = 1.0;
  }
  if ( paint == ${PAINT.lit} || paint == ${PAINT.blood} ) {
    color.rgb *= ( SUN_LIGHT * 0.45 + ( SKY_LIGHT + GROUND ) * 0.5 ) * RECIPROCAL_PI;
  } else if ( paint == ${PAINT.flat} ) {
    color.rgb *= ( SUN_LIGHT * max( dot( vFront, SUN_DIRECTION ), 0.0 ) + mix( GROUND, SKY_LIGHT, vFront.y * 0.5 + 0.5 ) ) * RECIPROCAL_PI;
  } else if ( paint == ${PAINT.smoke} ) {
    vec3 above = textureGrad( lightAbove, vUv, across, down ).rgb, below = textureGrad( lightBelow, vUv, across, down ).rgb;
    vec3 light = SUN_LIGHT * six( SUN_DIRECTION, above, below )
      + SKY_LIGHT * six( vec3( 0.0, 1.0, 0.0 ), above, below ) + GROUND * six( vec3( 0.0, -1.0, 0.0 ), above, below );
    color.rgb = color.rgb * light * RECIPROCAL_PI + textureGrad( glowMap, vUv, across, down ).rgb * vColor.rgb * vGlow;
  }
  color.a *= clamp( vSurface, 0.0, 1.0 );
  if ( adds ) color.rgb *= color.a;
  #ifdef USE_FOG
    if ( fogDensity > 0.0 ) {
      vec3 way = vHazePosition * mat3( viewMatrix );
      float haze = hazeShare( cameraPosition, way, fogDensity );
      color.rgb = adds ? color.rgb * ( 1.0 - haze ) : mix( color.rgb, skyHaze( normalize( way ) ), haze );
    }
  #endif
  #ifdef TONE_MAPPING
    color.rgb = toneMapping( color.rgb );
  #endif
  color = linearToOutputTexel( color );
  // Light is added to the picture, and everything else covers it.
  gl_FragColor = ( adds ? vec4( color.rgb, 0.0 ) : vec4( color.rgb * color.a, color.a ) ) * shown();
  covers = adds ? gl_FragColor : vec4( gl_FragColor.a );
  smoke = vec4( gl_FragColor.a );
}
`;

function constant(value: number): THREE.DataTexture {
  const texture = new THREE.DataTexture(new Uint8Array(4).fill(value), 1, 1);
  texture.needsUpdate = true;
  return texture;
}
const WHITE = constant(255), BLACK = constant(0);

const vec4 = (values: readonly number[]): THREE.Vector4 => new THREE.Vector4().fromArray(values);

const BRIGHTENS = { blendSrc: THREE.DstColorFactor, blendDst: THREE.OneFactor } as const, ADDS = { blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcColorFactor } as const,
  COVERS = { blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor } as const;

/** How a paint goes into the picture, whose colours are already those of the screen.
 * There, plain adding would make faint light much too bright. */
export function blendOf(paint: number): { blendSrc: THREE.BlendingSrcFactor; blendDst: THREE.BlendingDstFactor } {
  return paint === PAINT.lamp ? BRIGHTENS : paint === PAINT.add ? ADDS : COVERS;
}

/** What the shader needs to know about a look. The pictures come later. */
export interface PaintValues {
  readonly paint: number;
  readonly tint: THREE.Vector4;
  readonly mask: THREE.Vector4;
  readonly cutoff: number;
  map: THREE.Texture;
  glowMap: THREE.Texture;
  lightAbove: THREE.Texture;
  lightBelow: THREE.Texture;
}

export function paintValues(paint: number, look: ParticleLook | null): PaintValues {
  const color = look ? look.color : [1, 1, 1, 1];
  // Unity's older shaders have a tint that the newer ones only keep in the file.
  const tinted = look && paint !== PAINT.lit && paint !== PAINT.flat ? look.tint.map((value, i) => value * color[i]) : [...color];
  if (look && (paint === PAINT.add || paint === PAINT.plain)) {
    const old = look.shader.startsWith('Particle') ? 2 : 1;
    for (let i = 0; i < 3; i++) tinted[i] *= look.strength * old;
    tinted[3] = Math.min(1, tinted[3] * (old * (paint === PAINT.plain && look.tint[3] < 0.6 ? 2 : 1)));
  }
  return {
    paint, tint: vec4(tinted), mask: vec4(look?.mask ?? [0, 0, 0, 1]), cutoff: paint === PAINT.lit ? look?.cutoff ?? 0 : 0,
    map: WHITE, glowMap: BLACK, lightAbove: WHITE, lightBelow: WHITE,
  };
}

/** The material that all particles share. `ParticleDraw` changes its values from look to look. */
export function particleMaterial(particles: { value: THREE.Texture }): THREE.ShaderMaterial {
  const { paint, tint, mask, cutoff, map, glowMap, lightAbove, lightBelow } = paintValues(PAINT.lamp, null);
  const material = new THREE.ShaderMaterial({
    name: 'effect', vertexShader: VERTEX, fragmentShader: FRAGMENT, fog: true, transparent: true, depthWrite: false, side: THREE.DoubleSide,
    blending: THREE.CustomBlending, ...blendOf(paint),
    uniforms: {
      ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog),
      map: { value: map }, glowMap: { value: glowMap }, lightAbove: { value: lightAbove }, lightBelow: { value: lightBelow },
      tint: { value: tint }, mask: { value: mask }, cutoff: { value: cutoff }, place: { value: IN_FRONT }, scale: { value: new THREE.Vector2() }, paint: { value: paint },
    },
  });
  material.uniforms.particles = particles;
  return material;
}
